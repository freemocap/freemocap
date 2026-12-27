"""A reset replaces the server's process and leaves none of its processes behind, however it is interrupted."""

import asyncio
from contextlib import asynccontextmanager
import multiprocessing
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import textwrap
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, call

import httpx
import psutil
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from uvicorn import Server as UvicornServer

import freemocap
from freemocap.app.server_parent import RESET_EXIT_CODE, run_server
from freemocap.app.server_process import FORCED_EXIT_CODE

WINDOWS = sys.platform == 'win32'
# Also in a Git worktree, whose environment has another checkout installed.
ENVIRONMENT = dict(os.environ, PYTHONPATH=str(Path(freemocap.__file__).parents[1]), PYTHONUTF8='1')


@pytest.fixture(autouse=True)
def signal_handlers():
    """The parent keeps its handlers until it ends; this test process needs its own back."""
    numbers = [getattr(signal, name) for name in ('SIGINT', 'SIGTERM', 'SIGBREAK') if hasattr(signal, name)]
    handlers = {number: signal.getsignal(number) for number in numbers}
    yield
    for number, handler in handlers.items():
        signal.signal(number, handler)


def write_script(path: Path, source: str) -> list[str]:
    path.write_text(textwrap.dedent(source))
    return [sys.executable, str(path)]


def wait_until(condition, seconds=20.0):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if value := condition():
            return value
        time.sleep(0.05)
    pytest.fail(f'Not within {seconds:g} s: {condition}')


def lines(path: Path) -> list[str]:
    return path.read_text().splitlines() if path.exists() else []


def test_parent_starts_the_server_again_after_each_reset(tmp_path):
    starts = tmp_path / 'starts.txt'
    server = write_script(tmp_path / 'server.py', f'''
        import os, sys
        with open({str(starts)!r}, 'a') as stream:
            stream.write(f'{{os.getpid()}}\\n')
        with open({str(starts)!r}) as stream:
            sys.exit({RESET_EXIT_CODE} if len(stream.readlines()) < 3 else 7)
    ''')
    assert run_server(server) == 7
    assert len(set(lines(starts))) == 3


@pytest.mark.parametrize('code', [0, 1, 15])
def test_parent_never_restarts_a_server_that_stopped_or_failed(tmp_path, code):
    starts = tmp_path / 'starts.txt'
    server = write_script(tmp_path / 'server.py', f'''
        import sys
        with open({str(starts)!r}, 'a') as stream:
            stream.write('start\\n')
        sys.exit({code})
    ''')
    assert run_server(server) == code
    assert lines(starts) == ['start']


def start_parent(tmp_path: Path, server: list[str]) -> subprocess.Popen:
    parent = write_script(tmp_path / 'parent.py', f'''
        from freemocap.app.server_parent import leave_like_server, run_server
        leave_like_server(run_server({server!r}))
    ''')
    return subprocess.Popen(parent, env=ENVIRONMENT, creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if WINDOWS else 0,
                            start_new_session=not WINDOWS)


def test_stopping_in_the_middle_of_a_reset_wins(tmp_path):
    """Ctrl+C reaches parent and server alike; a server that is busy resetting must not come back."""
    starts = tmp_path / 'starts.txt'
    server = write_script(tmp_path / 'server.py', f'''
        import signal, sys, time
        stop = []
        signal.signal(signal.{'SIGBREAK' if WINDOWS else 'SIGINT'}, lambda *_: stop.append(1))
        signal.signal(signal.SIGTERM, lambda *_: stop.append(1))
        with open({str(starts)!r}, 'a') as stream:
            stream.write('start\\n')
        until = time.monotonic() + 30
        while not stop and time.monotonic() < until:
            time.sleep(0.05)
        sys.exit({RESET_EXIT_CODE})
    ''')
    parent = start_parent(tmp_path, server)
    try:
        wait_until(lambda: lines(starts))
        if WINDOWS:
            parent.send_signal(signal.CTRL_BREAK_EVENT)
        else:
            os.killpg(parent.pid, signal.SIGINT)
        assert parent.wait(timeout=20) == 0
        assert lines(starts) == ['start']
    finally:
        parent.kill()


@pytest.mark.skipif(WINDOWS, reason='Windows has no signal for one process')
def test_a_signal_for_the_parent_alone_reaches_the_server(tmp_path):
    received = tmp_path / 'received.txt'
    server = write_script(tmp_path / 'server.py', f'''
        import signal, sys, time
        def note(signum, frame):
            with open({str(received)!r}, 'a') as stream:
                stream.write(signal.Signals(signum).name + '\\n')
            sys.exit(0)
        signal.signal(signal.SIGINT, note)
        signal.signal(signal.SIGTERM, note)
        open({str(received)!r}, 'w').close()
        time.sleep(30)
    ''')
    parent = start_parent(tmp_path, server)
    try:
        wait_until(received.exists)
        parent.send_signal(signal.SIGINT)
        assert parent.wait(timeout=20) == 0
        # Two SIGINT, from the terminal and from the parent, would make uvicorn skip its cleanup.
        assert lines(received) == ['SIGTERM']
    finally:
        parent.kill()


@pytest.mark.parametrize('code', [0, 1, 0xC0000005] if WINDOWS else [0, 1, -signal.SIGTERM, -signal.SIGKILL])
def test_parent_leaves_the_way_the_server_did(code):
    program = f'from freemocap.app.server_parent import leave_like_server; leave_like_server({int(code)})'
    assert subprocess.run([sys.executable, '-c', program], env=ENVIRONMENT, timeout=30).returncode == code


SERVER_PROCESS = '''
    import asyncio, multiprocessing, subprocess, sys, time
    import freemocap.app.server_process as module
    from freemocap.app.server_process import ServerProcess

    process = ServerProcess(can_reset=True)
    flag = multiprocessing.Value('b', False)

    async def close_cameras():
        pass

    async def serve(start=lambda: None, close=close_cameras, saving=lambda: False):
        process.serve(kill_flag=flag, close_cameras=close, saving_recording=saving)
        start()
        until = time.monotonic() + 60
        while not flag.value and time.monotonic() < until:
            await asyncio.sleep(0.05)

    def note(path):
        open(path, 'w').close()
'''


def start_server_process(tmp_path: Path, main: str) -> subprocess.Popen:
    return subprocess.Popen(write_script(tmp_path / 'server.py', textwrap.dedent(SERVER_PROCESS) + textwrap.dedent(main)),
                            env=ENVIRONMENT)


def test_server_saves_a_recording_and_stops_once_its_parent_is_gone(tmp_path):
    parent = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
    ready, saved = tmp_path / 'ready.txt', tmp_path / 'saved.txt'
    server = start_server_process(tmp_path, f'''
        async def save_recording():
            assert not flag.value, 'The kill flag would have cut the recording off'
            await asyncio.sleep(0.5)
            note({str(saved)!r})

        if __name__ == '__main__':
            process.stop_after({parent.pid})
            asyncio.run(serve(start=lambda: note({str(ready)!r}), close=save_recording))
            sys.exit(5)
    ''')
    try:
        wait_until(ready.exists)
        assert server.poll() is None
        parent.kill()
        assert server.wait(timeout=10) == 5
        assert saved.exists()
    finally:
        parent.kill()
        server.kill()


def test_server_that_is_still_loading_ends_with_its_parent(tmp_path):
    parent = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
    loading = tmp_path / 'loading.txt'
    server = start_server_process(tmp_path, f'''
        if __name__ == '__main__':
            process.stop_after({parent.pid})
            note({str(loading)!r})
            time.sleep(60)
    ''')
    try:
        wait_until(loading.exists)
        assert server.poll() is None
        parent.kill()
        assert server.wait(timeout=10) == FORCED_EXIT_CODE
    finally:
        parent.kill()
        server.kill()


def test_server_started_by_a_parent_that_is_already_gone_ends(tmp_path):
    parent = subprocess.Popen([sys.executable, '-c', 'pass'])
    parent.wait(timeout=30)
    started = tmp_path / 'started.txt'
    server = start_server_process(tmp_path, f'''
        if __name__ == '__main__':
            note({str(started)!r})
            process.stop_after({parent.pid})
            time.sleep(60)
    ''')
    try:
        assert server.wait(timeout=30) == FORCED_EXIT_CODE
        assert started.exists()
    finally:
        server.kill()


def test_reset_ends_a_server_that_hangs_together_with_all_its_workers(tmp_path):
    """Also what a worker has started, such as the process pool of a video synchronization."""
    pids = tmp_path / 'pids.txt'
    server = start_server_process(tmp_path, f'''
        async def hang():
            time.sleep(60)  # Even with an event loop that no longer runs.

        def work():
            program = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
            with open({str(pids)!r}, 'w') as stream:
                stream.write(f'{{multiprocessing.current_process().pid}} {{program.pid}}\\n')
            time.sleep(60)

        def start():
            multiprocessing.get_context('spawn').Process(target=work).start()
            while not module.os.path.exists({str(pids)!r}) or not open({str(pids)!r}).read().endswith('\\n'):
                time.sleep(0.05)
            process.reset()

        if __name__ == '__main__':
            module.STOP_SECONDS = 1.0
            asyncio.run(serve(start=start, close=hang))
    ''')
    try:
        assert server.wait(timeout=40) == RESET_EXIT_CODE
        for pid in map(int, pids.read_text().split()):
            wait_until(lambda pid=pid: not psutil.pid_exists(pid), seconds=5)
    finally:
        server.kill()


@pytest.mark.parametrize('save_seconds, saved_in_time', [(60.0, True), (0.5, False)])
def test_saving_a_recording_gets_more_time_but_not_forever(tmp_path, save_seconds, saved_in_time):
    saved = tmp_path / 'saved.txt'
    server = start_server_process(tmp_path, f'''
        async def save_recording():
            await asyncio.sleep(3)
            note({str(saved)!r})

        if __name__ == '__main__':
            module.STOP_SECONDS = 1.0
            module.SAVE_SECONDS = {save_seconds}
            asyncio.run(serve(start=process.reset, close=save_recording, saving=lambda: not module.os.path.exists({str(saved)!r})))
            sys.exit(5)
    ''')
    try:
        assert server.wait(timeout=30) == (5 if saved_in_time else RESET_EXIT_CODE)
        assert saved.exists() is saved_in_time
    finally:
        server.kill()


def test_the_camera_manager_tells_when_a_recording_is_being_saved():
    from skellycam.core.camera_group.camera_backend_manager import CameraBackendManager
    from skellycam.core.ipc.process_management.managed_worker import WorkerMode
    from skellycam.core.ipc.process_management.worker_registry import WorkerRegistry
    kill_flag = multiprocessing.Value('b', False)
    registry = WorkerRegistry(global_kill_flag=kill_flag, worker_mode=WorkerMode.THREAD)
    assert CameraBackendManager(global_kill_flag=kill_flag, worker_registry=registry)._recording_requested is False


def test_nothing_that_fails_on_the_way_keeps_a_hanging_server_alive(tmp_path):
    server = start_server_process(tmp_path, '''
        def fail(*_):
            raise PermissionError('A worker that is just ending')

        if __name__ == '__main__':
            module.STOP_SECONDS = 0.5
            module._kill_workers = fail
            asyncio.run(serve(start=process.end_in_time))
    ''')
    try:
        assert server.wait(timeout=30) == FORCED_EXIT_CODE
    finally:
        server.kill()


@pytest.fixture
def served(monkeypatch):
    """The routes on a small app. Its deadline is a mock: a real one would end this test process."""
    from freemocap.api.http.app import shutdown
    from freemocap.app.server_process import ServerProcess
    process = ServerProcess(can_reset=True)
    monkeypatch.setattr(process, 'end_in_time', Mock())
    kill_flag = SimpleNamespace(value=False)
    close = AsyncMock()
    monkeypatch.setattr(shutdown, 'close_camera_groups', close)

    @asynccontextmanager
    async def lifespan(app):
        process.serve(kill_flag=kill_flag, close_cameras=close, saving_recording=lambda: False)
        yield

    app = FastAPI(lifespan=lifespan)
    app.state.global_kill_flag = kill_flag
    app.state.server_process = process
    app.include_router(shutdown.shutdown_router)
    with TestClient(app) as client:
        yield SimpleNamespace(client=client, process=process, kill_flag=kill_flag, close=close)


def test_reset_answers_before_the_cameras_are_closed(served):
    release = asyncio.Event()
    served.close.side_effect = release.wait
    assert served.client.get('/reset').status_code == 405
    response = served.client.post('/reset')
    assert response.status_code == 202, response.text
    assert response.json()['status'] == 'reset_initiated'
    assert served.process.reset_requested
    assert not served.kill_flag.value
    served.process.end_in_time.assert_called_with()
    served.client.portal.call(release.set)
    wait_until(lambda: served.kill_flag.value, seconds=5)


def test_reset_goes_on_when_the_cameras_cannot_be_closed(served):
    served.close.side_effect = RuntimeError('Shared memory is gone')
    assert served.client.post('/reset').status_code == 202
    wait_until(lambda: served.kill_flag.value, seconds=5)
    assert served.process.reset_requested


def test_reset_is_refused_when_nothing_would_start_the_server_again(served):
    served.process.can_reset = False
    assert served.client.post('/reset').status_code == 409
    assert not served.process.reset_requested
    assert not served.kill_flag.value
    served.close.assert_not_awaited()


def test_stop_server_has_its_deadline_before_a_camera_can_block_it(served):
    served.close.side_effect = lambda: served.process.end_in_time.assert_called_with()
    assert served.client.post('/shutdown').status_code == 200
    assert served.kill_flag.value


async def test_every_stop_has_a_deadline():
    """Ctrl+C reaches uvicorn alone. The parent waits for the server, however long that takes."""
    from freemocap.app.serve_application import serve_application
    from freemocap.app.server_process import ServerProcess

    class Server(UvicornServer):
        started = True
        should_exit = False

        def __init__(self):
            pass

        async def serve(self):
            await asyncio.sleep(0.3)
            app.state.server_process.end_in_time.assert_not_called()
            self.should_exit = True
            await asyncio.sleep(0.3)

    app = FastAPI()
    app.state.global_kill_flag = SimpleNamespace(value=False)
    app.state.fatal_error = None
    app.state.server_process = Mock(spec=ServerProcess)
    await asyncio.wait_for(serve_application(server=Server(), app=app), timeout=5)
    app.state.server_process.end_in_time.assert_called_with()


def test_stop_server_wins_over_an_earlier_reset(served):
    release = asyncio.Event()
    served.close.side_effect = release.wait
    served.client.post('/reset')
    served.close.side_effect = None
    assert served.client.post('/shutdown').status_code == 200
    assert not served.process.reset_requested
    served.client.portal.call(release.set)


@pytest.fixture
def entry(monkeypatch):
    import freemocap.__main__ as entry
    monkeypatch.setattr(entry.multiprocessing, 'freeze_support', lambda: None)
    # A failing test must never start a real server: it would end the one that is running on this computer.
    monkeypatch.setattr(entry, 'main', AsyncMock(side_effect=AssertionError('Started a real server')))
    for name in [name for name in sys.modules if name.startswith('_pydevd_bundle')]:
        monkeypatch.delitem(sys.modules, name)
    return entry


def test_launch_starts_the_same_command_again_as_the_server(entry, monkeypatch):
    from freemocap.app import server_parent
    monkeypatch.setattr(sys, 'argv', ['freemocap', '--port', '50001'])
    monkeypatch.setattr(sys, 'orig_argv', ['python', '-X', 'dev', '-m', 'freemocap', '--port', '50001'])
    run = Mock(return_value=3)
    leave = Mock(side_effect=SystemExit)
    monkeypatch.setattr(server_parent, 'run_server', run)
    monkeypatch.setattr(server_parent, 'leave_like_server', leave)
    with pytest.raises(SystemExit):
        entry.run_main()
    run.assert_called_once_with([sys.executable, '-X', 'dev', '-m', 'freemocap', '--port', '50001', '--parent', str(os.getpid())])
    leave.assert_called_once_with(3)


@pytest.mark.parametrize('debugged', [False, True])
def test_the_server_runs_in_the_launched_process_only_under_a_debugger(entry, monkeypatch, debugged):
    """Breakpoints keep working without any debugger setting; only a reset is not available there."""
    from freemocap.app import server_parent, server_process
    monkeypatch.setattr(sys, 'argv', ['freemocap'] + ([] if debugged else ['--parent', '4321']))
    if debugged:
        monkeypatch.setitem(sys.modules, '_pydevd_bundle', SimpleNamespace())
    monkeypatch.setattr(server_parent, 'run_server', Mock(side_effect=AssertionError('No second parent')))
    watch, main = Mock(), AsyncMock()
    monkeypatch.setattr(server_process.ServerProcess, 'stop_after', watch)
    monkeypatch.setattr(entry, 'main', main)
    entry.run_main()
    assert main.await_args.kwargs['server_process'].can_reset is not debugged
    assert watch.call_args_list == ([] if debugged else [call(4321)])


def process_tree(pid: int) -> list[psutil.Process]:
    top = psutil.Process(pid)
    return [top, *top.children(recursive=True)]


@pytest.mark.e2e
def test_real_server_is_replaced_and_leaves_nothing_behind(tmp_path):
    (tmp_path / 'telemetry_config.json').write_text('{"telemetry_enabled": false}')
    with socket.create_server(('127.0.0.1', 0)) as free:
        port = free.getsockname()[1]
    url = f'http://127.0.0.1:{port}'

    def server_pid(other_than=None):
        try:
            pid = httpx.get(f'{url}/health', timeout=2).json()['pid']
        except httpx.HTTPError:
            return None
        return pid if pid != other_than else None

    seen = []
    with open(tmp_path / 'server.log', 'wb') as log:
        started = subprocess.Popen([sys.executable, '-m', 'freemocap', '--port', str(port)], cwd=tmp_path, stdout=log,
                                   stderr=subprocess.STDOUT, env=dict(ENVIRONMENT, FREEMOCAP_BASE_FOLDER=str(tmp_path)))
    try:
        first = wait_until(server_pid, seconds=90)
        old_server = psutil.Process(first)
        assert httpx.post(f'{url}/reset', timeout=20).status_code == 202
        second = wait_until(lambda: server_pid(other_than=first), seconds=90)
        assert not old_server.is_running()
        seen = process_tree(started.pid)
        assert second in [process.pid for process in seen]
        assert httpx.post(f'{url}/shutdown', timeout=20).status_code == 200
        assert started.wait(timeout=40) == 0
        assert not psutil.wait_procs(seen, timeout=10)[1]
    finally:
        for process in seen or (process_tree(started.pid) if started.poll() is None else []):
            try:
                process.kill()
            except psutil.NoSuchProcess:
                pass
