import asyncio
import logging
import multiprocessing
import os
import signal
import sys
from threading import Event


def force_utf8_output() -> None:
    # A piped stdout on Windows defaults to cp1252, which cannot encode skellylogs' "└>>" prefix; frozen apps ignore PYTHON* variables.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


force_utf8_output()

from freemocap.app.serve_application import serve_application

# Ensure sys.stdout/sys.stderr are valid — PyInstaller frozen subprocesses
# may set them to None, which breaks libraries like tqdm that write to stderr.
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w")

logger = logging.getLogger(__name__)


async def main(force_preferred_port:bool=True, *, reload_stop=None, server_port: int | None = None, route_inventory_path: str | None = None) -> None:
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
    log_relay = LogRelay(get_websocket_log_queue())
    log_relay.start()
    producers_stopped = Event()
    producers_stopped.set()
    try:
        await _run_application(force_preferred_port, log_relay, producers_stopped, reload_stop=reload_stop,
                               server_port=server_port, route_inventory_path=route_inventory_path)
    finally:
        if producers_stopped.is_set():
            log_relay.stop()
        else:
            # A failed worker shutdown must not remove its remaining log consumer.
            logger.error("Worker shutdown incomplete; log reader remains active until process exit")


async def _run_application(force_preferred_port, log_relay, producers_stopped, *, reload_stop=None,
                           server_port: int | None = None, route_inventory_path: str | None = None) -> None:
    # Heavy imports are here (not at module level) so that multiprocessing
    # child processes don't re-import the entire app tree on Windows.
    # Windows uses the `spawn` start method, which re-executes this file
    # in every child process — but only `main()` needs these imports,
    # and children never call `main()`.
    import uvicorn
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
            # A paused video keeps its connection open, and Uvicorn waits for it forever, also after a second Ctrl+C.
            # Keep this well under the 10 s after which the desktop app kills the backend.
            timeout_graceful_shutdown=3,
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
    args = parser.parse_args()
    if args.reload:
        if args.port is not None or args.route_inventory is not None:
            parser.error('--reload cannot be combined with --port or --route-inventory')
        if getattr(sys, 'frozen', False):
            parser.error('--reload is only available when running Python source')
        from freemocap.app.dev_reload import run_reload
        run_reload()
        return
    asyncio.run(main(server_port=args.port, route_inventory_path=args.route_inventory))


def console_main() -> None:
    """The `freemocap` command and `python -m freemocap`. It ends with `os._exit`: at a normal exit, Python waits for
    each multiprocessing queue to send its last messages, and a queue whose reader process ended never does."""
    try:
        run_main()
    except Exception as e:
        logger.exception(f"Unhandled exception: {e}")
        os._exit(1)
    print("Done!", flush=True)
    os._exit(0)


if __name__ == "__main__":
    multiprocessing.freeze_support()  # Required for PyInstaller + multiprocessing on Windows
    console_main()
