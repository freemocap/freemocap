import asyncio
import logging
import multiprocessing
import os
import signal
import sys
from threading import Event

# Ensure sys.stdout/sys.stderr are valid — PyInstaller frozen subprocesses
# may set them to None, which breaks libraries like tqdm that write to stderr.
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w")

logger = logging.getLogger(__name__)


async def main(force_preferred_port:bool=True, *, reload_stop=None, server_port: int | None = None, route_inventory_path: str | None = None, server_process=None) -> None:
    # Configure logging once, at startup — NOT at import time. freemocap's
    # package __init__ stays side-effect free so sandboxes/CI/child processes
    # can import it without I/O or thread spawns.
    from skellylogs import configure_logging, create_websocket_log_queue, LogLevels
    from freemocap.system.default_paths import get_log_file_path
    # This application owns its log queue even when a reload supervisor spawned
    # it. SkellyLogs otherwise treats non-MainProcess processes as plain workers
    # and skips logging initialization when no queue is supplied.
    configure_logging(LogLevels.TRACE, ws_queue=create_websocket_log_queue(),
                      log_file_path=get_log_file_path())

    from skellylogs import get_websocket_log_queue
    from freemocap.api.websocket.log_relay import LogRelay
    from freemocap.app.server_process import ServerProcess
    log_relay = LogRelay(get_websocket_log_queue())
    log_relay.start()
    producers_stopped = Event()
    producers_stopped.set()
    try:
        await _run_application(force_preferred_port, log_relay, producers_stopped, reload_stop=reload_stop,
                               server_port=server_port, route_inventory_path=route_inventory_path,
                               server_process=server_process or ServerProcess())
    finally:
        if producers_stopped.is_set():
            log_relay.stop()
        else:
            # A failed worker shutdown must not remove its remaining log consumer.
            logger.error("Worker shutdown incomplete; log reader remains active until process exit")


async def _run_application(force_preferred_port, log_relay, producers_stopped, *, reload_stop=None,
                           server_port: int | None = None, route_inventory_path: str | None = None,
                           server_process) -> None:
    # Heavy imports are here (not at module level) so that multiprocessing
    # child processes don't re-import the entire app tree on Windows.
    # Windows uses the `spawn` start method, which re-executes this file
    # in every child process — but only `main()` needs these imports,
    # and children never call `main()`.
    import uvicorn
    from skellycam.core.camera_group.camera_group_manager import close_camera_groups
    from skellycam.core.ipc.process_management.worker_registry import WorkerRegistry
    from skellycam.core.ipc.process_management.managed_worker import WorkerMode
    from skellycam.utilities.kill_process_on_port import kill_process_on_port
    from skellycam.utilities.wait_functions import await_1s

    from freemocap.api.server_constants import (
        HOSTNAME,
        find_available_port,
        PREFERRED_PORT,
        format_port_sentinel,
    )
    from freemocap.app.app import create_fastapi_app
    from freemocap.app.freemocap_application import get_freemocap_app
    from freemocap.app.serve_application import serve_application
    from freemocap.api.websocket.closing_aware_protocol import ClosingAwareWebSocketProtocol
    from freemocap.utilities.asyncio_exception_handler import suppress_proactor_connection_reset


    if server_port is not None:
        if not 1 <= server_port <= 65535:
            raise ValueError("Explicit server port must be between 1 and 65535")
        port = server_port
    elif force_preferred_port:
        port = PREFERRED_PORT
        kill_process_on_port(port=port)
    else:
        port = find_available_port()
    # Print the port sentinel to stdout so the Electron main process can discover it.
    # flush=True ensures it arrives immediately even when stdout is buffered.
    print(format_port_sentinel(port=port), flush=True)

    suppress_proactor_connection_reset(asyncio.get_running_loop())

    global_kill_flag = multiprocessing.Value("b", False)
    worker_registry = WorkerRegistry(
        global_kill_flag=global_kill_flag,
        worker_mode=WorkerMode.PROCESS
    )

    server: uvicorn.Server | None = None
    signum_to_signal_name = {
        signal.SIGINT: "signal.SIGINT",
        signal.SIGTERM: "signal.SIGTERM",
    }

    def handle_signal(signum: int, frame: object) -> None:
        """Handle shutdown signals."""
        logger.info(f"Received signal {signum}({signum_to_signal_name[signum]}), initiating shutdown...")
        global_kill_flag.value = True
        if server:
            server.should_exit = True

    for sigint, signal_name in signum_to_signal_name.items():
        logger.trace(f"Registering shutdown signal {sigint}: ({signum_to_signal_name[sigint]})")
        signal.signal(sigint, handle_signal)

    try:
        producers_stopped.clear()
        worker_registry.start_heartbeat()
        app = create_fastapi_app(
            global_kill_flag=global_kill_flag,
            worker_registry=worker_registry,
            port=port,
        )

        app.state.log_relay = log_relay
        app.state.server_process = server_process
        cameras = get_freemocap_app().camera_group_manager
        server_process.serve(
            kill_flag=global_kill_flag,
            close_cameras=close_camera_groups,
            # Stays set until a recording is saved completely, also while it is being stopped.
            saving_recording=lambda: cameras._recording_requested,
        )

        if route_inventory_path is not None:
            from freemocap.api.route_inventory import write_route_inventory
            write_route_inventory(app, route_inventory_path)

        config = uvicorn.Config(
            app=app,
            host=HOSTNAME,
            port=port,
            log_level="warning",
            ws=ClosingAwareWebSocketProtocol,
            # Live images are already JPEG-compressed. Compressing the complete
            # CBOR frame again adds synchronous send work on the API event loop.
            ws_per_message_deflate=False,
            reload=False,
        )
        server = uvicorn.Server(config)

        logger.info(f"Starting server on {HOSTNAME}:{port}")
        await serve_application(server=server, app=app, reload_stop=reload_stop)

    except KeyboardInterrupt:
        logger.info("Keyboard interrupt received")
    except Exception as e:
        logger.error(f"Fatal error: {e}")
        raise
    finally:
        global_kill_flag.value = True
        try:
            if server:
                server.should_exit = True
                await await_1s()
        finally:
            worker_registry.shutdown_all()
            producers_stopped.set()
            logger.info("FreeMoCap workers shut down")

def run_main() -> None:
    import argparse

    multiprocessing.freeze_support()
    parser = argparse.ArgumentParser(description='FreeMoCap backend')
    parser.add_argument('--reload', action='store_true', help='Developer mode: restart after Python edits; interrupts active jobs')
    parser.add_argument('--port', type=int, help='Bind this port without terminating another server')
    parser.add_argument('--route-inventory', help='Write the registered HTTP and WebSocket route inventory as JSON')
    parser.add_argument('--parent', type=int, help=argparse.SUPPRESS)  # Passed by the launched process, see server_parent.
    args = parser.parse_args()
    if args.reload:
        if args.port is not None or args.route_inventory is not None:
            parser.error('--reload cannot be combined with --port or --route-inventory')
        if getattr(sys, 'frozen', False):
            parser.error('--reload is only available when running Python source')
        from freemocap.app.dev_reload import run_reload
        run_reload()
        return
    # A debugger follows the launched process, so there the server runs in it, without a reset.
    if args.parent is None and '_pydevd_bundle' not in sys.modules:
        from freemocap.app import server_parent
        server_parent.leave_like_server(server_parent.run_server(
            [sys.executable, *sys.orig_argv[1:], '--parent', str(os.getpid())]))

    from freemocap.app.server_process import ServerProcess
    server_process = ServerProcess(can_reset=args.parent is not None)
    if args.parent is not None:
        server_process.stop_after(args.parent)
    try:
        asyncio.run(main(server_port=args.port, route_inventory_path=args.route_inventory, server_process=server_process))
    except Exception:
        if not server_process.reset_requested:
            raise
        logger.exception("The server did not stop cleanly for its reset")
    if server_process.reset_requested:
        server_process.leave(0)
if __name__ == "__main__":
    multiprocessing.freeze_support()  # Required for PyInstaller + multiprocessing on Windows
    try:
        run_main()
    except Exception as e:
        logger.exception(f"Unhandled exception: {e}")
        os._exit(1)
    print("Done!")
    os._exit(0)
