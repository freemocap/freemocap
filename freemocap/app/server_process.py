"""How the server's own process ends: for a stop, for a reset, or because the process that launched it is gone.

Every stop has a deadline. Once it is over, the process ends by force, together with its workers.
"""
import asyncio
from collections.abc import Awaitable, Callable
from contextlib import suppress
import logging
import multiprocessing
import os
import sys
import threading
import time

import psutil

from freemocap.app.server_parent import RESET_EXIT_CODE

logger = logging.getLogger(__name__)

STOP_SECONDS = 30.0
SAVE_SECONDS = 300.0  # On top, for a recording. The timestamps of an hour with four cameras take about two minutes.
FORCED_EXIT_CODE = 15
_CHECK_SECONDS = 0.1


class ServerProcess:
    def __init__(self, *, can_reset: bool = False) -> None:
        self.can_reset = can_reset
        self.reset_requested = False
        self._kill_flag = None
        self._deadline: threading.Thread | None = None

    def serve(self, *, kill_flag, close_cameras: Callable[[], Awaitable[None]],
              saving_recording: Callable[[], bool]) -> None:
        """From here on there is something to stop; before, the process can just end."""
        self._loop = asyncio.get_running_loop()
        self._close_cameras = close_cameras
        self._saving_recording = saving_recording
        self._kill_flag = kill_flag

    def stop_after(self, parent_pid: int) -> None:
        """Stop once that process is gone: nobody would see this server any more, or could stop it."""
        def wait() -> None:
            with suppress(psutil.NoSuchProcess):
                psutil.Process(parent_pid).wait()
            if self._kill_flag is None:
                self._leave_by_force()
            self._stop()

        threading.Thread(target=wait, name='ParentWatch', daemon=True).start()

    def reset(self) -> None:
        """Stop, and leave with the exit code that makes the parent start a new server."""
        self.reset_requested = True
        self._stop()

    def _stop(self) -> None:
        self.end_in_time()
        asyncio.run_coroutine_threadsafe(self._close_cameras_and_stop(), self._loop)

    async def _close_cameras_and_stop(self) -> None:
        # The kill flag ends the camera workers at once, and a recording would lack its timestamps.
        try:
            await self._close_cameras()
        except Exception:
            logger.exception('Closing the cameras failed; they end with the server process')
        self._kill_flag.value = True

    def end_in_time(self) -> None:
        """Give the stop that is under way a deadline. Asking again does not move it."""
        if self._deadline is None:
            self._deadline = threading.Thread(target=self._end_by_force, name='StopDeadline', daemon=True)
            self._deadline.start()

    def _end_by_force(self) -> None:
        stopping = saving = 0.0
        while stopping < STOP_SECONDS:
            time.sleep(_CHECK_SECONDS)
            if saving < SAVE_SECONDS and self._saving_recording():
                saving += _CHECK_SECONDS
            else:
                stopping += _CHECK_SECONDS
        try:
            _kill_workers()
            # In a thread of its own: a log that cannot be written must not keep the process alive either.
            report = threading.Thread(target=logger.error, daemon=True,
                                      args=(f'The server did not stop within {STOP_SECONDS:g} s and was ended',))
            report.start()
            report.join(1)
        finally:
            self._leave_by_force()

    def _leave_by_force(self) -> None:
        exit_code = RESET_EXIT_CODE if self.reset_requested else FORCED_EXIT_CODE
        if sys.platform == 'win32':
            # Ends the process at once. os._exit lets every DLL clean up first, which can hang on a stuck thread.
            os.kill(os.getpid(), exit_code)
        os._exit(exit_code)

    def leave(self, exit_code: int) -> None:
        os._exit(RESET_EXIT_CODE if self.reset_requested else exit_code)


def _kill_workers() -> None:
    processes = []
    for worker in multiprocessing.active_children():
        with suppress(psutil.Error):
            process = psutil.Process(worker.pid)
            processes += [process, *process.children(recursive=True)]
    for process in processes:
        with suppress(psutil.Error):
            process.kill()
