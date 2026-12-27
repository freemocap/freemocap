"""The copied videos of a synchronization are deleted as soon as nobody can import them any more, and not before."""
import multiprocessing
import os
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest
from skellycam.core.ipc.process_management.managed_worker import WorkerMode
from skellycam.core.ipc.process_management.worker_registry import WorkerRegistry

from freemocap.api.http.mocap import mocap_router
from freemocap.api.http.recording_import.import_router import import_router
from freemocap.app import app as app_module
from freemocap.core.pipeline.posthoc import sync_job_folder
from freemocap.core.pipeline.posthoc.sync_job import SyncJob
from freemocap.core.pipeline.posthoc.sync_job_manager import SyncJobManager
from freemocap.tests.sync_job_stand_ins import crash, fail, finish, hold_a_video

WAIT_SECONDS = 60


@pytest.fixture
def temp(tmp_path, monkeypatch):
    folder = tmp_path / 'temp'
    folder.mkdir()
    monkeypatch.setattr(tempfile, 'tempdir', str(folder))
    return folder


@pytest.fixture
def jobs(temp, monkeypatch):
    kill_flag = multiprocessing.Value('b', False)
    registry = WorkerRegistry(global_kill_flag=kill_flag, worker_mode=WorkerMode.PROCESS)
    manager = SyncJobManager(global_kill_flag=kill_flag, worker_registry=registry)
    app = SimpleNamespace(sync_job_manager=manager,
                          create_sync_job=lambda request, **options: manager.create_job(request=request, **options))
    monkeypatch.setattr(mocap_router, 'get_freemocap_app', lambda: app)
    yield manager
    manager.shutdown()


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(mocap_router.mocap_router)
    app.include_router(import_router)
    with TestClient(app) as client:
        yield client


@pytest.fixture
def videos(tmp_path):
    paths = [tmp_path / name for name in ('left.mp4', 'right.mp4')]
    for path in paths:
        path.write_bytes(b'video')
    return paths


def synchronize(client, monkeypatch, videos, work):
    monkeypatch.setattr(SyncJob, '_run', staticmethod(work))
    response = client.post('/recording-import/synchronize', json=dict(videoPaths=[str(path) for path in videos]))
    assert response.status_code == 202, response.text
    return response.json()['job_id']


def wait_until(condition):
    deadline = time.monotonic() + WAIT_SECONDS
    while not condition():
        assert time.monotonic() < deadline
        time.sleep(0.05)


def status_of(manager, job_id):
    manager.refresh_progress()
    return next(task for task in manager.task_state.snapshot()[1] if task.task_id == f'sync:{job_id}')


def test_cancelled_synchronization_deletes_its_videos(client, jobs, monkeypatch, temp, videos):
    job_id = synchronize(client, monkeypatch, videos, hold_a_video)
    wait_until(lambda: list(temp.glob('*/working')))
    assert client.delete(f'/mocap/synchronization/jobs/{job_id}').status_code == 200
    assert not list(temp.iterdir())
    assert all(path.read_bytes() == b'video' for path in videos)


@pytest.mark.parametrize('work, error', [(fail, 'no flash found'), (crash, 'exited with code 3')])
def test_failed_synchronization_deletes_its_videos(client, jobs, monkeypatch, temp, videos, work, error):
    job_id = synchronize(client, monkeypatch, videos, work)
    wait_until(lambda: status_of(jobs, job_id).status == 'failed')
    wait_until(lambda: jobs.refresh_progress() or not list(temp.iterdir()))
    assert error in status_of(jobs, job_id).error


def test_finished_synchronization_keeps_its_videos_until_the_server_ends(client, jobs, monkeypatch, temp, videos):
    job_id = synchronize(client, monkeypatch, videos, finish)
    wait_until(lambda: status_of(jobs, job_id).status == 'complete' and not jobs.get_job(job_id).is_alive)
    jobs.refresh_progress()
    assert len(list(temp.glob('*/raw/*.mp4'))) == 2
    jobs.shutdown()
    assert not list(temp.iterdir())


def test_server_that_ends_deletes_the_videos_of_a_running_synchronization(client, jobs, monkeypatch, temp, videos):
    synchronize(client, monkeypatch, videos, hold_a_video)
    wait_until(lambda: list(temp.glob('*/working')))
    jobs.shutdown()
    assert not list(temp.iterdir())


def test_synchronization_that_cannot_start_leaves_nothing(client, jobs, temp, tmp_path, videos):
    same_name = tmp_path / 'other' / 'left.mp4'
    same_name.parent.mkdir()
    same_name.write_bytes(b'video')
    response = client.post('/recording-import/synchronize', json=dict(videoPaths=[str(videos[0]), str(same_name)]))
    assert response.status_code == 400
    assert not list(temp.iterdir())


def test_job_that_cannot_be_created_leaves_nothing(client, jobs, monkeypatch, temp, videos):
    monkeypatch.setattr(SyncJob, 'start', lambda self: (_ for _ in ()).throw(RuntimeError('no process')))
    with pytest.raises(RuntimeError, match='no process'):
        client.post('/recording-import/synchronize', json=dict(videoPaths=[str(path) for path in videos]))
    assert not list(temp.iterdir())


def test_folder_goes_as_soon_as_its_files_are_free(temp):
    folder = sync_job_folder.create_sync_folder()
    held = (folder / 'left.mp4').open('wb')
    threading.Timer(0.5, held.close).start()
    sync_job_folder.delete_sync_folder(folder)
    assert not list(temp.iterdir())


def test_videos_of_a_crashed_server_are_deleted_and_no_others(temp, monkeypatch):
    crashed = subprocess.Popen([sys.executable, '-c', ''])
    crashed.wait()

    def folder_of(process_id):
        with monkeypatch.context() as patch:
            patch.setattr(os, 'getpid', lambda: process_id)
            folder = sync_job_folder.create_sync_folder()
        (folder / 'raw').mkdir()
        (folder / 'raw' / 'left.mp4').write_bytes(b'video')
        return folder

    from_an_older_version = temp / 'freemocap_sync_1a2b3c4d'
    from_an_older_version.mkdir()
    folder_of(crashed.pid)
    kept = {folder_of(os.getpid()), folder_of(os.getppid()), from_an_older_version}
    sync_job_folder.delete_abandoned_sync_folders()
    assert set(temp.iterdir()) == kept


async def test_server_that_starts_looks_for_videos_of_a_crashed_one(monkeypatch, tmp_path):
    looked = threading.Event()
    monkeypatch.setattr(app_module, 'delete_abandoned_sync_folders', looked.set)
    for name in ('logger', 'build_tracked_skeletons', '_log_system_info', 'initialize_telemetry', 'shutdown_telemetry'):
        monkeypatch.setattr(app_module, name, Mock())
    monkeypatch.setattr(app_module, 'close_camera_groups', AsyncMock())
    monkeypatch.setattr(app_module, 'get_default_freemocap_base_folder_path', lambda: str(tmp_path))
    monkeypatch.setattr(app_module, 'get_freemocap_app', Mock(return_value=Mock(streaming_outputs=Mock(aclose=AsyncMock()))))
    app = FastAPI()
    app.state.global_kill_flag = SimpleNamespace(value=False)
    app.state.port = 0
    async with app_module.app_lifespan(app=app):
        assert looked.wait(WAIT_SECONDS)
