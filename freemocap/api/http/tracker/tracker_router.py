"""What the pipeline editor needs from skellytracker: its catalog, its checks and its save.

Each route returns skellytracker's own public records; Tracker owns node types, pipelines, models and the rules of a
pipeline file, so this router defines none of them. A save must also be a pipeline that FreeMoCap can track with.
"""
from typing import Any

from fastapi import APIRouter, Body, HTTPException, status
from pydantic import BaseModel
from skellytracker.core.pipelines import (
    EditablePipeline,
    PipelineCheck,
    PipelineExistsError,
    PipelineFormat,
    PipelineInvalidError,
    PipelineModel,
    PipelineNotFoundError,
    PipelineOffer,
    PipelineProblem,
    check_pipeline,
    list_node_types,
    list_pipeline_models,
    list_pipeline_offers,
    load_pipeline,
    open_pipeline_for_edit,
    pipeline_format,
    pipeline_layout,
    pipeline_problems,
    save_pipeline,
)
from skellytracker.core.pipelines.nodes import NodeTypeInfo

tracker_router = APIRouter(prefix="/tracker", tags=["Tracker catalog"])


@tracker_router.get("/nodes", operation_id="tracker_list_node_types")
def tracker_list_node_types() -> list[NodeTypeInfo]:
    """Every node type: ports with port types, params and the JSON Schema of the params."""
    return list_node_types()


@tracker_router.get("/format", operation_id="tracker_get_pipeline_format")
def tracker_get_pipeline_format() -> PipelineFormat:
    """The names, the outputs and the empty pipeline of the file format."""
    return pipeline_format()


@tracker_router.get("/models", operation_id="tracker_list_models")
def tracker_list_models() -> list[PipelineModel]:
    """The models that a node can use, with their sizes."""
    return list_pipeline_models()


@tracker_router.get("/pipelines", operation_id="tracker_list_pipelines")
def tracker_list_pipelines() -> list[PipelineOffer]:
    """The pipelines that skellytracker offers, also a file of the user that does not load."""
    return list_pipeline_offers()


@tracker_router.get("/pipelines/{key}", operation_id="tracker_open_pipeline")
def tracker_open_pipeline(key: str) -> EditablePipeline:
    """The config for the editor: a file of the user as it is, and a copy of each other pipeline."""
    try:
        return open_pipeline_for_edit(key)
    except PipelineNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc.args[0])) from exc
    except (ValueError, RuntimeError, OSError) as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc


class PipelineConfigCheck(BaseModel):
    """Each reason why the config cannot be saved, or with none, the resolved `check`."""

    problems: list[PipelineProblem]
    check: PipelineCheck | None = None


@tracker_router.post("/pipelines/check", operation_id="tracker_check_pipeline_config")
def tracker_check_pipeline_config(config: dict[str, Any] = Body(...)) -> PipelineConfigCheck:
    """Run every load check of skellytracker, including the node rules and the sidecar checks, on a config."""
    if problems := pipeline_problems(config):
        return PipelineConfigCheck(problems=problems)
    loaded = load_pipeline(config)
    try:
        pipeline_layout(loaded)
    except ValueError as exc:
        problems = [PipelineProblem(str(exc))]
    return PipelineConfigCheck(problems=problems, check=check_pipeline(loaded))


class PipelineSaveRequest(BaseModel):
    config: dict[str, Any]
    replaces: str | None = None
    """The hash of the file that the user means to replace."""


class PipelineSaveResult(BaseModel):
    """`saved` has the key and the new hash. With `problems`, nothing changed. With `exists`, the user must confirm to replace that file."""

    problems: list[PipelineProblem] = []
    exists: str | None = None
    exists_sha256: str | None = None
    key: str | None = None
    sha256: str | None = None


@tracker_router.post("/pipelines", operation_id="tracker_save_pipeline")
def tracker_save_pipeline(request: PipelineSaveRequest) -> PipelineSaveResult:
    """Save a pipeline in the folder of the user. The settings offer it at once."""
    from freemocap.app.freemocap_application import get_freemocap_app
    try:
        if problems := tracker_check_pipeline_config(request.config).problems:
            return PipelineSaveResult(problems=problems)
        saved = save_pipeline(request.config, replaces=request.replaces)
    except PipelineInvalidError as exc:
        return PipelineSaveResult(problems=exc.problems)
    except PipelineExistsError as exc:
        return PipelineSaveResult(exists=exc.file_name, exists_sha256=exc.sha256)
    except (OSError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Could not save the pipeline: {exc}") from exc
    get_freemocap_app().tracking_downloads.read_pipelines()
    return PipelineSaveResult(key=saved.key, sha256=saved.sha256)
