from fastapi import FastAPI
from fastapi.testclient import TestClient
from skellytracker.core.pipelines import export_pipeline, list_node_types, load_pipeline

from freemocap.api.http.tracker.tracker_router import tracker_router

BUILT_IN = "yolox-rtmw-wholebody@skellytracker"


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


def test_pipelines_list_the_built_ins():
    keys = [entry["key"] for entry in make_client().get("/tracker/pipelines").json()]
    assert BUILT_IN in keys


def test_pipeline_config_is_the_minimal_export():
    client = make_client()
    assert client.get(f"/tracker/pipelines/{BUILT_IN}").json() == export_pipeline(load_pipeline(BUILT_IN))
    assert client.get("/tracker/pipelines/nothing@nowhere").status_code == 404


def test_check_runs_tracker_node_rules_on_an_edited_config():
    client = make_client()
    config = export_pipeline(load_pipeline(BUILT_IN))
    valid = client.post("/tracker/pipelines/check", json=config).json()
    assert valid["error"] is None
    assert "wholebody" in valid["check"]["output_schema"]
    first_of = next(node for node in config["nodes"] if node["type"] == "first_of")
    first_of["inputs"].append("wholebody.keypoints@prev")
    refused = client.post("/tracker/pipelines/check", json=config).json()
    assert refused["check"] is None
    assert "V-node.first_of-1" in refused["error"]


def test_detectors_list_onnx_model_keys():
    entries = make_client().get("/tracker/detectors").json()
    assert any(entry["key"].startswith("rtmw-wholebody133@") for entry in entries)
