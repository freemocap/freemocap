"""The routes of the 2D tracking settings. SkellyTracker owns the facts and the texts, so the tests of those are there."""
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient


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


def test_the_setup_of_a_pipeline_that_is_gone_says_so_and_still_gives_the_providers(monkeypatch, tmp_path):
    from freemocap.api.http.onnx.pipeline_setup_router import pipeline_setup_router
    from freemocap.app import freemocap_application
    from freemocap.core.tracking.tracking_downloads import TrackingDownloads
    monkeypatch.setenv("SKELLYTRACKER_USER_ROOT", str(tmp_path / "models"))
    downloads = TrackingDownloads()
    monkeypatch.setattr(freemocap_application, "get_freemocap_app", lambda: SimpleNamespace(tracking_downloads=downloads))
    app = FastAPI()
    app.include_router(pipeline_setup_router)
    client = TestClient(app)
    default = client.get("/onnx/pipelines/setup").json()
    assert default["description_error"] is None and [row["key"] for row in default["precisions"]][0] == "auto"
    gone = client.get("/onnx/pipelines/setup", params={"pipeline": "mine@user"}).json()
    assert gone["description_error"] == "The pipeline mine@user is not on this computer." and gone["execution_providers"]
