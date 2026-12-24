"""The downloads of the 2D tracking settings: one at a time, with a clear end, and only from the plan of the server."""
import subprocess
import sys
import threading
from types import SimpleNamespace

import pytest

from freemocap.core.tracking import tracking_downloads
from freemocap.core.tracking.tracking_downloads import DownloadRefusedError, TrackingDownloads

ITEMS = (SimpleNamespace(key="person", filename="a.onnx"), SimpleNamespace(key="body", filename="a.onnx"))


@pytest.fixture
def downloads(monkeypatch):
    monkeypatch.setattr(tracking_downloads, "missing_model_files", lambda _: SimpleNamespace(items=ITEMS, total_bytes=30))
    return TrackingDownloads()


def finish(downloads: TrackingDownloads):
    downloads._thread.join(timeout=10)
    return downloads.job


def test_the_progress_adds_up_over_files_with_the_same_name(downloads, monkeypatch):
    def download(plan, *, progress, cancel):
        progress(plan.items[0], 10)
        progress(plan.items[1], 20)

    monkeypatch.setattr("skellytracker.core.detectors.download_models", download)
    downloads.download_model_files("standard")
    job = finish(downloads)
    assert (job.state, job.bytes_done, job.bytes_total) == ("done", 30, 30)


def test_a_second_download_is_refused_until_the_first_one_stops(downloads, monkeypatch):
    from skellytracker.core.detectors import DownloadCancelledError
    started = threading.Event()

    def download(plan, *, progress, cancel):
        started.set()
        cancel.wait(10)
        raise DownloadCancelledError

    monkeypatch.setattr("skellytracker.core.detectors.download_models", download)
    downloads.download_model_files("standard")
    started.wait(10)
    with pytest.raises(DownloadRefusedError):
        downloads.download_model_files("standard")
    assert downloads.cancel().state == "cancelling"
    assert finish(downloads).state == "cancelled"
    downloads.download_model_files("standard")  # a cancelled download does not block the next one
    downloads.close()


def test_a_failed_download_gives_its_error_and_does_not_block_the_next_one(downloads, monkeypatch):
    def fail(plan, **_):
        raise OSError("disk full")

    monkeypatch.setattr("skellytracker.core.detectors.download_models", fail)
    downloads.download_model_files("standard")
    job = finish(downloads)
    assert (job.state, job.error) == ("failed", "disk full")
    monkeypatch.setattr("skellytracker.core.detectors.download_models", lambda plan, **_: None)
    downloads.download_model_files("standard")
    assert finish(downloads).state == "done"


def test_nothing_starts_when_no_file_is_missing(monkeypatch):
    monkeypatch.setattr(tracking_downloads, "missing_model_files", lambda _: SimpleNamespace(items=(), total_bytes=0))
    with pytest.raises(DownloadRefusedError):
        TrackingDownloads().download_model_files("standard")


def test_the_list_has_the_offers_of_skellytracker_and_why_a_recording_cannot_use_one(monkeypatch, tmp_path):
    from skellytracker.core.pipelines import list_pipeline_offers
    monkeypatch.setenv("SKELLYTRACKER_USER_ROOT", str(tmp_path / "models"))
    downloads = TrackingDownloads()
    downloads.read_pipelines()
    offers = list_pipeline_offers()
    assert [row["key"] for row in downloads.pipelines] == [offer.key for offer in offers]
    for row, offer in zip(downloads.pipelines, offers, strict=True):
        assert (row["recording_problem"] is None) == ("body" in offer.layout.gives)


def test_a_failed_refresh_keeps_the_list_and_does_not_stop_the_next_try(monkeypatch):
    def fail(**_):
        raise OSError("offline")

    monkeypatch.setattr("skellytracker.core.pipelines.refresh_pipeline_offers", fail)
    downloads = TrackingDownloads()
    assert downloads.find("test@lab") == "offline" and downloads.pipelines
    monkeypatch.setattr("skellytracker.core.pipelines.refresh_pipeline_offers", lambda **_: None)
    assert downloads.find("test@lab") is None


def test_an_execution_provider_that_needs_no_download_is_refused():
    with pytest.raises(DownloadRefusedError):
        TrackingDownloads().install_execution_provider("cpu")


def test_a_job_of_an_execution_provider_ends_with_the_result_of_skellytracker(monkeypatch):
    from skellytracker.core import eps
    job = eps.EpJob(9, lambda cancel, progress: eps.EpJobResult("failed", "no network"))
    monkeypatch.setattr(eps, "install_job", lambda key: job)
    downloads = TrackingDownloads()
    assert downloads.install_execution_provider("any").bytes_total == 9
    ended = finish(downloads)
    assert (ended.state, ended.error) == ("failed", "no network")


def test_a_request_right_after_startup_cannot_meet_a_half_loaded_skellytracker():
    code = (
        "import sys, threading\n"
        "from freemocap.core.tracking.tracking_downloads import TrackingDownloads\n"
        "threading.Thread.start = lambda self: None\n"
        "TrackingDownloads().start()\n"
        "assert {'skellytracker.core.eps', 'skellytracker.core.pipelines'} <= set(sys.modules)\n"
    )
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert result.returncode == 0, result.stderr
