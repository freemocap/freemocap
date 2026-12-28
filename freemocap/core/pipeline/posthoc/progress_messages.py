from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from skellycam.core.types.type_overloads import CameraIdString
from freemocap.core.pipeline.dataflow.processing_plan import ProcessingPlan


class RunTimingSnapshot(BaseModel):
    """Server-measured duration; one motion frame spans all recorded cameras."""

    model_config = ConfigDict(frozen=True, extra="forbid", allow_inf_nan=False)
    elapsed_seconds: float = Field(ge=0)
    motion_frame_count: int | None = Field(default=None, ge=0)
    seconds_per_motion_frame: float | None = Field(default=None, ge=0)


class ItemProgressSnapshot(BaseModel):
    """Progress of one independently counted item within an operation, such as one video."""

    model_config = ConfigDict(frozen=True, extra="forbid", allow_inf_nan=False)
    label: str = Field(min_length=1)
    completed: int = Field(ge=0)
    total: int = Field(ge=0)
    unit: str = Field(min_length=1)


class MeasureSnapshot(BaseModel):
    """A number that shows how well an operation is getting on, from its start until now."""

    model_config = ConfigDict(frozen=True, extra="forbid", allow_inf_nan=False)
    label: str = Field(min_length=1)
    unit: str
    values: tuple[float, ...] = Field(min_length=1)


class OperationProgressSnapshot(BaseModel):
    """One independently executing operation, described by its producer."""

    model_config = ConfigDict(frozen=True, extra="forbid", allow_inf_nan=False)
    operation_id: str = Field(min_length=1)
    label: str = Field(min_length=1)
    stage: str | None = None
    effects: tuple[Literal["read_record", "read_live", "write_disk", "display"], ...] = ()
    dependencies: tuple[str, ...] = ()
    waiting_for: tuple[str, ...] = ()
    files_read: tuple[str, ...] = ()
    files_written: tuple[str, ...] = ()
    status: Literal["waiting", "running", "complete", "failed", "cancelled"]
    progress_fraction: float | None = Field(default=None, ge=0, le=1)
    detail: str = ""
    completed: int | None = Field(default=None, ge=0)
    total: int | None = Field(default=None, ge=0)
    unit: str | None = None
    items: tuple[ItemProgressSnapshot, ...] = ()
    measure: MeasureSnapshot | None = None
    elapsed_seconds: float | None = Field(default=None, ge=0)
    seconds_per_motion_frame: float | None = Field(default=None, ge=0)


@dataclass
class PipelineProgressMessage:
    pipeline_id: str = ""
    pipeline_type: str = ""
    phase: str = ""
    progress_fraction: float = 0.0
    detail: str = ""
    recording_name: str = ""
    recording_path: str = ""
    # None means this producer has no operation update, not "erase prior work".
    operations: tuple[OperationProgressSnapshot, ...] | None = None
    timing: RunTimingSnapshot | None = None
    plan: ProcessingPlan | None = None


@dataclass
class VideoNodeProgressMessage(PipelineProgressMessage):
    camera_id: CameraIdString = ""


@dataclass
class AggregatorNodeProgressMessage(PipelineProgressMessage):
    pass


@dataclass
class SyncJobProgressMessage(PipelineProgressMessage):
    message_type: str = "sync_progress"
