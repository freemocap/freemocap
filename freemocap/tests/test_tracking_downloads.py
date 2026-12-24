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


def test_an_absent_description_comes_by_itself_and_a_failure_does_not_stop_the_next_try(monkeypatch):
    here, online = [], []

    def refresh(_):
        if not online:
            raise OSError("offline")
        here.extend(online)

    monkeypatch.setattr(tracking_downloads, "missing_model_files", lambda _: SimpleNamespace(items=ITEMS) if here else None)
    monkeypatch.setattr("skellytracker.core.detectors.refresh_model_source", refresh)
    monkeypatch.setattr("skellytracker.core.detectors.download_models", lambda *_, **__: pytest.fail("the user must ask for the models"))
    downloads = TrackingDownloads()
    assert downloads.get_description("experimental") == "offline"
    online.append("file")
    assert downloads.get_description("experimental") is None
    monkeypatch.setattr("skellytracker.core.detectors.refresh_model_source", lambda _: pytest.fail("it is here"))
    assert downloads.get_description("experimental") is None


def test_a_pipeline_has_the_name_of_its_file_and_says_whether_it_needs_a_download(monkeypatch):
    from skellytracker.core.pipelines import PipelineNotFoundError

    def find(key):
        if key.startswith("rfdetr"):
            raise PipelineNotFoundError("not here")
        return SimpleNamespace(name=f"Name of {key}")

    plans = {"high_res": SimpleNamespace(items=("a.onnx",)), "experimental": None}
    monkeypatch.setattr("skellytracker.core.pipelines.get_pipeline", find)
    monkeypatch.setattr(tracking_downloads, "missing_model_files", lambda name: plans.get(name, SimpleNamespace(items=())))
    downloads = TrackingDownloads()
    downloads.read_pipelines()
    assert downloads.pipelines["standard"] == {"name": "Name of yolox-rtmw-wholebody@skellytracker", "needs_download": False}
    assert downloads.pipelines["high_res"]["needs_download"]
    assert downloads.pipelines["experimental"] == {"name": "rfdetr-rtmw-wholebody", "needs_download": True}


def test_an_execution_provider_that_needs_no_download_is_refused():
    with pytest.raises(DownloadRefusedError):
        TrackingDownloads().install_execution_provider("cpu")


@pytest.mark.parametrize(("result", "state", "error"), [
    ({"ok": ("cuda",)}, "done", None), ({"cancelled": ("cuda",)}, "cancelled", None),
    ({"failed": (("cuda", "offline", "no network"),)}, "failed", "no network")])
def test_an_install_ends_with_the_result_of_skellytracker(monkeypatch, result, state, error):
    from skellytracker.core import eps
    from skellytracker.core.eps import InstallResult
    row = SimpleNamespace(key="cuda", label="CUDA", state="not_installed", installed=False, catalog_status="ready", download_bytes=9)
    monkeypatch.setattr(eps, "status", lambda: SimpleNamespace(eps=(row,)))
    monkeypatch.setattr(eps, "plan_install", lambda keys, **_: keys)
    monkeypatch.setattr(eps, "install", lambda plan, **_: InstallResult(**result))
    downloads = TrackingDownloads()
    downloads.install_execution_provider("cuda")
    job = finish(downloads)
    assert (job.state, job.error) == (state, error)


@pytest.mark.parametrize(("code", "state"), [("wrong-results", "done"), (None, "failed")])
def test_an_install_whose_test_failed_ends_well_only_when_the_provider_is_stopped(monkeypatch, code, state):
    """The files are then installed, and the settings show the stop. Another failure of the check is a failed install."""
    from skellytracker.core import eps
    from skellytracker.core.eps import InstallResult
    row = SimpleNamespace(key="cuda", label="CUDA", state="not_installed", installed=False, usable=False, catalog_status="ready", download_bytes=9,
                          checks=[SimpleNamespace(device_key="gpu:0", name="Card", reason_code=code, usable=False)])
    monkeypatch.setattr(eps, "status", lambda: SimpleNamespace(eps=(row,)))
    monkeypatch.setattr(eps, "plan_install", lambda keys, **_: keys)
    monkeypatch.setattr(eps, "install", lambda plan, **_: InstallResult(failed=(("cuda", "verify-failed", "difference 3"),)))
    downloads = TrackingDownloads()
    downloads.install_execution_provider("cuda")
    assert finish(downloads).state == state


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
