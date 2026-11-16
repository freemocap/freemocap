"""Read-only views of skellytracker's pipeline catalog for the pipeline editor.

Each route returns skellytracker's own public records unchanged; Tracker owns node types, pipelines
and detectors, so this router adds no fields and defines no node rules.
"""
from typing import Any

from fastapi import APIRouter, Body, HTTPException, status
from pydantic import BaseModel
from skellytracker.core.detectors import DetectorEntry, list_detectors
from skellytracker.core.pipelines import (
    PipelineCheck,
    PipelineEntry,
    PipelineNotFoundError,
    check_pipeline,
    export_pipeline,
    list_node_types,
    list_pipelines,
    load_pipeline,
)
from skellytracker.core.pipelines.nodes import NodeTypeInfo

tracker_router = APIRouter(prefix="/tracker", tags=["Tracker catalog"])


@tracker_router.get("/nodes", operation_id="tracker_list_node_types")
def tracker_list_node_types() -> list[NodeTypeInfo]:
    """Every node type: ports with port types, params and the JSON Schema of the params."""
    return list_node_types()


@tracker_router.get("/pipelines", operation_id="tracker_list_pipelines")
def tracker_list_pipelines() -> list[PipelineEntry]:
    """The built-in and user pipeline files that skellytracker finds."""
    return list_pipelines()


@tracker_router.get("/pipelines/{key}", operation_id="tracker_get_pipeline_config")
def tracker_get_pipeline_config(key: str) -> dict[str, Any]:
    """The minimal config of one catalog pipeline, as `export_pipeline(resolved=False)` writes it."""
    try:
        return export_pipeline(load_pipeline(key))
    except PipelineNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc


class PipelineConfigCheck(BaseModel):
    """Tracker's load checks of an edited config: `error` is the first failed rule (with its rule ID), else `check`."""

    error: str | None = None
    check: PipelineCheck | None = None


@tracker_router.post("/pipelines/check", operation_id="tracker_check_pipeline_config")
def tracker_check_pipeline_config(config: dict[str, Any] = Body(...)) -> PipelineConfigCheck:
    """Run every load check of skellytracker, including the node rules and the sidecar checks, on a config."""
    try:
        return PipelineConfigCheck(check=check_pipeline(load_pipeline(config)))
    except ValueError as exc:
        # A refused config is a normal answer for an editor, not a request error.
        return PipelineConfigCheck(error=str(exc))


@tracker_router.get("/detectors", operation_id="tracker_list_detectors")
def tracker_list_detectors() -> list[DetectorEntry]:
    """The detector catalog of this machine: the model keys an `onnx_model` node can use."""
    return list_detectors()
