"""What a synchronization can do, in no time. In a module of its own, because every worker process imports it."""
import os
import time

from skelly_synchronize.core.models import SyncResult


def hold_a_video(*, request, **_):
    """In the middle of its work: Windows does not delete a file that a process has open."""
    with next(request.raw_video_folder_path.iterdir()).open('ab'):
        (request.raw_video_folder_path.parent / 'working').touch()
        time.sleep(3600)


def finish(*, request, result_pub, **_):
    result_pub.put(('ok', SyncResult(synchronized_video_folder_path=request.synchronized_video_folder_path, videos_before=[],
                                     videos_after=[], lags=[], debug_artifact_paths=[], elapsed_seconds=0.0)))


def fail(*, result_pub, **_):
    result_pub.put(('error', 'no flash found'))


def crash(**_):
    os._exit(3)
