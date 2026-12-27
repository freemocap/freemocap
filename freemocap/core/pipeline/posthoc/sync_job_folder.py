"""The folder a video synchronization works in: copies of the selected videos, and their cut versions next to them."""
import logging
import os
import re
import shutil
import tempfile
import time
from pathlib import Path

import psutil

logger = logging.getLogger(__name__)

_DELETE_SECONDS = 3.0


def create_sync_folder() -> Path:
    # The process ID tells a later server whether the one that made this folder is still running.
    return Path(tempfile.mkdtemp(prefix=f'freemocap_sync_pid{os.getpid()}_'))


def delete_sync_folder(folder: Path) -> None:
    deadline = time.monotonic() + _DELETE_SECONDS
    shutil.rmtree(folder, ignore_errors=True)
    while folder.exists() and time.monotonic() < deadline:
        time.sleep(0.05)  # Windows still refuses while a process that was just ended lets go of its files.
        shutil.rmtree(folder, ignore_errors=True)
    if folder.exists():
        logger.warning(f'Could not delete the copied videos in {folder}. The next start of the server tries again.')


def delete_abandoned_sync_folders() -> None:
    """Delete what servers that crashed left behind. The folder of a server that is still running stays."""
    for folder in Path(tempfile.gettempdir()).glob('freemocap_sync_pid*'):
        process_id = re.match(r'freemocap_sync_pid(\d+)_', folder.name)
        if process_id and not psutil.pid_exists(int(process_id[1])):
            delete_sync_folder(folder)
