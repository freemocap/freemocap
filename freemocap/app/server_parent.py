"""The process that is launched: it runs the server as a second process and starts it again after a reset.

Only the end of a process frees what tracking holds in memory and on the GPU, and any thread stuck in native code.
A process that has ended cannot start itself again, so this one waits for it. It loads nothing of the server, to
stay small.
"""
import os
import signal
import subprocess
import sys

RESET_EXIT_CODE = 86


def run_server(command: list[str]) -> int:
    """Start the server, again after every reset, and return the exit code of the last one."""
    server: subprocess.Popen | None = None
    stop_requested = False

    def stop(*_) -> None:
        nonlocal stop_requested
        stop_requested = True
        # A Windows console tells every process in it. Elsewhere the signal may have been for this process alone.
        # SIGTERM, because a second SIGINT makes uvicorn skip its cleanup.
        if sys.platform != 'win32' and server is not None:
            server.terminate()

    for name in ('SIGINT', 'SIGTERM', 'SIGBREAK'):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), stop)

    while True:
        server = subprocess.Popen(command)
        if stop_requested:
            server.terminate()  # The signal came too early for the new process.
        exit_code = server.wait()
        if exit_code != RESET_EXIT_CODE:
            return exit_code
        if stop_requested:
            return 0
        print('FreeMoCap server reset: starting it again', flush=True)


def leave_like_server(exit_code: int) -> None:
    """End this process the way the server ended, so that Electron or a terminal reports the same."""
    if exit_code < 0:
        if -exit_code != signal.SIGKILL:
            signal.signal(-exit_code, signal.SIG_DFL)
        os.kill(os.getpid(), -exit_code)
    # Windows crash codes arrive unsigned, and os._exit takes a signed number.
    os._exit(exit_code - 2 ** 32 if exit_code >= 2 ** 31 else exit_code)
