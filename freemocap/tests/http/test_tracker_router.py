from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from skellytracker.core.pipelines import list_node_types

from freemocap.api.http.tracker.tracker_router import tracker_router

BUILT_IN = "yolox-rtmw-wholebody@skellytracker"


@pytest.fixture(autouse=True)
def user_root(monkeypatch, tmp_path):
    """The folder of the user in these tests. A test must not write in the real one."""
    from freemocap.app import freemocap_application
    from freemocap.core.tracking.tracking_downloads import TrackingDownloads
    downloads = TrackingDownloads()
    monkeypatch.setenv("SKELLYTRACKER_USER_ROOT", str(tmp_path / "models"))
    monkeypatch.setattr(freemocap_application, "get_freemocap_app", lambda: SimpleNamespace(tracking_downloads=downloads))
    monkeypatch.setattr(TestClient, "downloads", downloads, raising=False)
    return tmp_path / "models"


def make_client() -> TestClient:
    app = FastAPI()
    app.include_router(tracker_router)
    return TestClient(app)


def test_nodes_are_tracker_node_types_with_param_schemas():
    nodes = make_client().get("/tracker/nodes").json()
    assert [node["type"] for node in nodes] == [node.type for node in list_node_types()]
    smooth_boxes = next(node for node in nodes if node["type"] == "smooth_boxes")
    assert smooth_boxes["outputs"] == [{"name": "boxes", "direction": "output", "port_types": ["boxes"], "required": False}]
    assert "filter.min_cutoff" in [param["name"] for param in smooth_boxes["params"]]
    assert smooth_boxes["params_schema"]["properties"]["reset_after_ms"]["type"] == "number"


def test_the_editor_gets_the_offers_the_models_and_the_format():
    client = make_client()
    assert BUILT_IN in [offer["key"] for offer in client.get("/tracker/pipelines").json()]
    assert all(model["sizes"] for model in client.get("/tracker/models").json())
    assert client.get("/tracker/format").json()["new_pipeline"]["nodes"] == []


def test_a_built_in_opens_as_a_copy():
    client = make_client()
    opened = client.get(f"/tracker/pipelines/{BUILT_IN}").json()
    assert opened["file_sha256"] is None and opened["config"]["source"]["name"] == "user"
    assert client.get("/tracker/pipelines/nothing@nowhere").status_code == 404


def test_check_gives_each_problem_with_its_node():
    client = make_client()
    config = client.get(f"/tracker/pipelines/{BUILT_IN}").json()["config"]
    valid = client.post("/tracker/pipelines/check", json=config).json()
    assert valid["problems"] == [] and "wholebody" in valid["check"]["output_schema"]
    first_of = next(node for node in config["nodes"] if node["type"] == "first_of")
    first_of["inputs"].append("wholebody.keypoints@prev")
    refused = client.post("/tracker/pipelines/check", json=config).json()
    assert refused["check"] is None
    assert ("V-node.first_of-1", first_of["id"]) in [(problem["rule"], problem["node_id"]) for problem in refused["problems"]]


def test_a_save_shows_in_the_settings_and_asks_before_it_replaces_a_file():
    client = make_client()
    config = client.get(f"/tracker/pipelines/{BUILT_IN}").json()["config"]
    saved = client.post("/tracker/pipelines", json={"config": config}).json()
    assert saved["problems"] == [] and saved["key"] in [offer["key"] for offer in client.downloads.pipelines]
    again = client.post("/tracker/pipelines", json={"config": config}).json()
    assert again["key"] is None and again["exists"] == f"{config['pipeline_id']}.pipeline.yaml" and again["exists_sha256"] == saved["sha256"]
    assert client.post("/tracker/pipelines", json={"config": config, "replaces": again["exists_sha256"]}).json()["key"] == saved["key"]


def test_a_pipeline_that_freemocap_cannot_track_with_is_not_saved(user_root):
    client = make_client()
    config = client.get(f"/tracker/pipelines/{BUILT_IN}").json()["config"]
    config["outputs"] = {"boxes": config["outputs"]["boxes"]}
    refused = client.post("/tracker/pipelines", json={"config": config}).json()
    assert refused["key"] is None and refused["problems"]
    assert not list(user_root.rglob("*.pipeline.yaml"))
