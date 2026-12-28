"""Metadata shared by calibration results and saved calibration artifacts."""

import numpy as np
from numpy.typing import NDArray
from pydantic import BaseModel, ConfigDict, Field, model_validator
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.tasks.calibration.calibration_task_config import CalibrationSolverMethod
from freemocap.core.tasks.calibration.shared.calibration_transform import CalibrationTransform
from freemocap.core.tasks.calibration.shared.groundplane_alignment import (
    CalibrationAlignmentMethod,
    GroundPlaneResult,
)


class CameraReprojectionError(BaseModel):
    """How far one camera's detected board corners are from the triangulated ones, over the whole recording."""

    model_config = ConfigDict(extra="forbid")

    camera_id: str
    corners: int
    median_px: float
    p90_px: float

    @classmethod
    def from_corner_errors(cls, *, camera_id: str, errors_px: NDArray[np.float64]) -> "CameraReprojectionError":
        seen = errors_px[np.isfinite(errors_px)]
        return cls(camera_id=camera_id, corners=len(seen),
                   median_px=float(np.median(seen)), p90_px=float(np.percentile(seen, 90)))


class CameraSharedViews(BaseModel):
    model_config = ConfigDict(extra="forbid")

    camera_id: str
    frames: int
    """In which another camera saw the board too."""


class CameraPairSharedViews(BaseModel):
    model_config = ConfigDict(extra="forbid")

    camera_ids: tuple[str, str]
    frames: int


class CalibrationMetadata(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    board: CharucoBoardDefinition
    # Median over every corner two or more cameras saw, not only the ones the solver drew. Views with fewer than
    # 6 corners give no board pose and are left out.
    reprojection_error_px: float
    # Empty in files saved before the error was measured per camera.
    camera_reprojection_errors: list[CameraReprojectionError] = Field(default_factory=list)
    # Empty in files saved before shared views were counted.
    camera_shared_views: list[CameraSharedViews] = Field(default_factory=list)
    camera_pair_shared_views: list[CameraPairSharedViews] = Field(default_factory=list)
    initial_cost: float
    final_cost: float
    n_iterations: int
    time_seconds: float = Field(alias="solver_time_seconds")
    # One observation is one corner seen by one camera: in the final solve, and drawn for it but dropped as an outlier.
    n_observations_used: int
    n_observations_rejected: int
    aligned: bool = False

    # Missing historical provenance remains unknown.
    solver_method: CalibrationSolverMethod | None = None
    recording_info: RecordingInfo | None = None
    alignment_method: CalibrationAlignmentMethod | None = None
    alignment_recording_id: str | None = None
    # Existing estimator evidence; not the applied scene-transform history.
    alignment_result: GroundPlaneResult | None = None
    transformation_history: list[CalibrationTransform] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_alignment(self) -> "CalibrationMetadata":
        if not self.aligned and (
            self.alignment_method is not None
            or self.alignment_recording_id is not None
            or self.alignment_result is not None
            or self.transformation_history
        ):
            raise ValueError("Alignment provenance requires aligned=True")
        if (
            self.alignment_result is not None
            and self.alignment_method is not None
            and self.alignment_result.method != self.alignment_method
        ):
            raise ValueError("Alignment method disagrees with its recorded result")
        return self
