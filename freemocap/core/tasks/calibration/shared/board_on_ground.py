"""The board where it lay when the user set the ground plane.

It is kept as pixels. That way every calibration of cameras that have not been moved since can stand on it: the one in
use, the live estimate and the one made from the next recording.
"""

from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Self

import numpy as np
from numpy.typing import NDArray
from pydantic import BaseModel, ConfigDict, FiniteFloat
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellycam.core.types.type_overloads import CameraIdString
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tasks.calibration.shared.groundplane_alignment import (
    CalibrationAlignmentMethod,
    GroundPlaneResult,
)
from freemocap.core.tasks.calibration.shared.groundplane_math import CharucoGeometryError, board_ground_plane
from freemocap.core.tasks.triangulation.helpers.triangulation_config import TriangulationConfig
from freemocap.core.tasks.triangulation.triangulator import Triangulator

FILENAME = "ground_plane_board.json"
OUTPUT_DATA_FOLDER = "output_data"
MAX_ERROR_PX = 5.0
"""Cameras that still stand as they were calibrated agree on the corners of a still board within one or two pixels."""


class BoardOnGround(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    squares_x: int
    squares_y: int
    corners_px: dict[CameraIdString, tuple[tuple[FiniteFloat, FiniteFloat] | None, ...]]
    """For each camera one entry per corner of the board, None where it did not see the corner."""

    @classmethod
    def from_pixels(cls, *, board: CharucoBoardDefinition, corners_px: Mapping[CameraIdString, NDArray[np.float64]]) -> Self:
        return cls(squares_x=board.squares_x, squares_y=board.squares_y, corners_px={
            camera_id: tuple((float(x), float(y)) if np.isfinite(x) else None for x, y in corners)
            for camera_id, corners in corners_px.items() if np.isfinite(corners).any()})

    def fits(self, board: CharucoBoardDefinition) -> bool:
        return (self.squares_x, self.squares_y) == (board.squares_x, board.squares_y)

    def pixels(self, *, camera_ids: Sequence[CameraIdString]) -> NDArray[np.float64]:
        """(cameras, corners, 2), NaN where a camera did not see a corner."""
        unseen = (None,) * ((self.squares_x - 1) * (self.squares_y - 1))
        return np.array([[corner or (np.nan, np.nan) for corner in self.corners_px.get(camera_id, unseen)]
                         for camera_id in camera_ids], dtype=np.float64)

    def save(self, *, recording_info: RecordingInfo) -> None:
        path = Path(recording_info.full_recording_path) / OUTPUT_DATA_FOLDER / FILENAME
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(self.model_dump_json(), encoding="utf-8")

    @classmethod
    def load(cls, *, recording_info: RecordingInfo) -> Self | None:
        path = Path(recording_info.full_recording_path) / OUTPUT_DATA_FOLDER / FILENAME
        return cls.model_validate_json(path.read_text(encoding="utf-8")) if path.is_file() else None


def ground_plane_of(
    *, cameras: Sequence[CameraModel], corners_px: NDArray[np.float64], board: CharucoBoardDefinition,
) -> GroundPlaneResult:
    """Where the board lies for these cameras.

    Raises CharucoGeometryError when they do not agree on it, as when one was moved between the click and the calibration.
    """
    triangulator = Triangulator(cameras=list(cameras))
    # Outlier rejection would set aside the one camera that disagrees, and nobody would hear of it.
    points = triangulator.triangulate(data2d=corners_px, config=TriangulationConfig(use_outlier_rejection=False)).points_3d
    errors_px = np.linalg.norm(corners_px - triangulator.project(points), axis=2)
    if not np.isfinite(errors_px).any():
        raise CharucoGeometryError("Fewer than two of its cameras saw the board.")
    if (error_px := float(np.nanmedian(errors_px))) > MAX_ERROR_PX:
        raise CharucoGeometryError(f"The cameras disagree on where the board is, by {error_px:.1f} px.")
    rotation, origin = board_ground_plane(
        points, board_points=board.corner_positions_board_frame,
        camera_centers=np.array([camera.extrinsics.world_position for camera in cameras]))
    return GroundPlaneResult(origin=origin, rotation_matrix=rotation, method=CalibrationAlignmentMethod.CHARUCO)
