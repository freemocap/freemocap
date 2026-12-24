"""An execution provider that failed on this computer: what the user reads, and what a start does."""
from concurrent.futures import CancelledError
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from skellytracker.core import eps

from freemocap.core.tracking import pipeline_tracker
from freemocap.core.tracking.pipeline_tracker import PipelineSelection
from freemocap.core.tracking.provider_stops import allowed_message, can_check_again, stop_message

DIRECTML = PipelineSelection(execution_provider="directml")


def row(key="directml", *, codes=(None,), failed_trial=None, installed=None):
    """A `PackStatus` with one graphics card for each reason code. None is a card that can run the provider."""
    checks = [SimpleNamespace(device_key=f"gpu:{n}", name=f"Card {n}", reason_code=code, usable=code is None) for n, code in enumerate(codes)]
    return SimpleNamespace(key=key, label=key.upper(), usable=any(check.usable for check in checks) or key == "cpu", checks=checks,
                           devices=[check for check in checks if check.usable], failed_trial=failed_trial, installed=installed)


@pytest.fixture
def host(monkeypatch):
    """The status of SkellyTracker, and the tests that FreeMoCap asks for. `result` is a reason code of a verdict."""
    host = SimpleNamespace(rows=[row(), row("cpu", codes=())], verified=[], result=None)

    def verify(keys, *, device_key=None, cancel=None, force=False):
        host.verified.append((keys[0], device_key))
        if host.result not in (None, "cancelled", "cpu-nodes"):
            host.rows[0] = row(codes=(host.result,), failed_trial=host.result)
        return (SimpleNamespace(ok=host.result is None, reason_code=host.result, reason=host.result),)

    monkeypatch.setattr(eps, "status", lambda: SimpleNamespace(eps=host.rows))
    monkeypatch.setattr(eps, "verify", verify)
    monkeypatch.setattr(pipeline_tracker, "_CORRECT_BUT_SLOW", set())
    host.start = lambda selection=DIRECTML: pipeline_tracker._test_before_first_use(selection, lambda _: None, lambda: False)
    return host


@pytest.mark.parametrize(("code", "text", "check"), [
    ("wrong-results", "CUDA gave wrong results in a test on this computer, so it is stopped.", True),
    ("trial-crashed", "CUDA crashed in a test on this computer, so it is stopped.", True),
    ("trial-timed-out", "CUDA did not finish a test on this computer, so it is stopped.", True),
    ("trial-error", "CUDA could not run a test on this computer, so it is stopped.", True),
    ("unclean-exits", "CUDA failed on this computer, so it is stopped.", False),
    ("not-installed", None, False)])
def test_each_failure_has_its_text_and_only_a_failed_test_can_be_repeated(code, text, check):
    stopped = row("cuda", codes=(code,))
    assert (stop_message(stopped), can_check_again(stopped), allowed_message(stopped)) == (text, check, None)


def test_a_stop_of_one_graphics_card_is_not_a_permission_of_the_user():
    other_card = row(codes=("wrong-results", None), failed_trial="wrong-results")
    assert "on Card 0, so it is stopped there" in stop_message(other_card) and allowed_message(other_card) is None
    allowed = row(failed_trial="wrong-results")
    assert stop_message(allowed) is None and "Tracking results may be wrong" in allowed_message(allowed) and can_check_again(allowed)


def test_a_provider_with_no_install_is_tested_before_its_first_use(host):
    host.start()
    host.rows[0] = row(installed=True)  # SkellyTracker tested this one at its install
    host.start()
    host.rows[0] = row(failed_trial="wrong-results")  # the user allowed it
    host.start()
    assert host.verified == [("directml", "gpu:0")]


def test_a_failed_first_test_stops_a_chosen_provider_with_the_reason(host):
    host.result = "wrong-results"
    with pytest.raises(RuntimeError, match="gave wrong results in a test"):
        host.start()


def test_correct_but_slow_results_do_not_repeat_the_test_at_each_start(host):
    host.result = "cpu-nodes"
    host.start()
    host.start()
    assert len(host.verified) == 1


def test_a_stop_of_the_run_ends_the_first_test(host):
    host.result = "cancelled"
    with pytest.raises(CancelledError):
        host.start()


def test_auto_says_what_is_stopped_and_what_it_uses(host, monkeypatch):
    host.rows[0] = row("cuda", codes=("wrong-results",), failed_trial="wrong-results")
    monkeypatch.setattr(eps, "recommend", lambda _: SimpleNamespace(
        chosen=SimpleNamespace(ep_key="cpu", device_key=None), options=(), offers=(),
        skipped=(SimpleNamespace(ep_key="cuda", failed_locally=True),)))
    note = pipeline_tracker._execution(PipelineSelection())[3]
    assert note == ("CUDA gave wrong results in a test on this computer, so it is stopped. Tracking uses the CPU, which is slower but accurate. "
                    "You can check it again in the 2D tracking settings.")


@pytest.mark.parametrize("runs", [[], [{"pipeline_id": "live"}]])
def test_check_again_waits_until_tracking_stops(monkeypatch, runs):
    from freemocap.api.http.onnx.pipeline_setup_router import pipeline_setup_router
    from freemocap.app import freemocap_application
    from freemocap.core.tracking.tracking_downloads import DownloadJob
    checked = []

    def check(key):
        checked.append(key)
        return DownloadJob("execution_provider_check", key)

    monkeypatch.setattr(freemocap_application, "get_freemocap_app", lambda: SimpleNamespace(
        inference_service=SimpleNamespace(run_models=lambda: runs), posthoc_pipeline_manager=SimpleNamespace(pipelines={}),
        tracking_downloads=SimpleNamespace(check_execution_provider=check)))
    app = FastAPI()
    app.include_router(pipeline_setup_router)
    response = TestClient(app).post("/onnx/pipelines/check", json={"execution_provider": "cuda"})
    if runs:
        assert (response.status_code, response.json()["detail"], checked) == (409, "Stop tracking first, then check again.", [])
    else:
        assert (response.status_code, checked) == (202, ["cuda"])
