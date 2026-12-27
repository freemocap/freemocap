"""One calibration recording as the aggregation node sees it: its detections, its counts and its live camera estimate."""

import logging
from collections.abc import Mapping
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from itertools import combinations
from pathlib import Path

import cv2
import numpy as np
from numpy.typing import NDArray
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellycam.core.types.type_overloads import CameraIdString, CameraIndexInt
from skellytracker.core.data_primitives.observation import Observation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.tasks.calibration.live_capture.capture_status import (
    CalibrationCaptureStatus,
    CameraPairViews,
    CapturedBoard,
    CapturedCamera,
    CapturedGroundPlane,
)
from freemocap.core.tasks.calibration.live_capture.corner_trace import CornerTrace
from freemocap.core.tasks.calibration.live_capture.detection_log import DetectionLog
from freemocap.core.tasks.calibration.live_capture.live_calibration import LensResult, LiveCalibration
from freemocap.core.tasks.calibration.live_capture.pose_arrays import invert_poses
from freemocap.core.tasks.calibration.live_capture.still_board import StillBoard
from freemocap.core.tasks.calibration.shared.board_on_ground import BoardOnGround
from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tasks.calibration.shared.groundplane_math import MIN_STILL_FRAMES
from freemocap.core.tasks.calibration.shared.shared_views import MIN_CORNERS
from freemocap.core.tracking.tracker_factory import CHARUCO_STAGE_NAME

logger = logging.getLogger(__name__)

FAR_MM = 50.0


@dataclass(frozen=True, slots=True)
class LiveEstimate:
    cameras: tuple[CameraModel, ...]
    """The cameras that have a place."""
    moved_far: bool
    """Another camera was placed, or the cameras jumped, so positions from before no longer continue into this one."""


class LiveCapture:
    def __init__(
        self,
        *,
        recording_info: RecordingInfo,
        board: CharucoBoardDefinition,
        camera_indices: Mapping[CameraIdString, CameraIndexInt],
        image_sizes: Mapping[CameraIdString, tuple[int, int]],
        align_to_ground_plane: bool,
        board_on_ground: BoardOnGround | None = None,
    ) -> None:
        self.recording_info = recording_info
        self._camera_indices = dict(camera_indices)
        self._ids = tuple(camera_indices)
        self._image_sizes = [image_sizes[camera_id] for camera_id in self._ids]
        self._align_to_ground_plane = align_to_ground_plane
        self._board_on_ground = board_on_ground
        # One lens at a time: solving one takes up to a second, and OpenCV lets the frame loop run meanwhile.
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="LiveCalibrationLens")
        self._start(board)

    def use_board(self, board: CharucoBoardDefinition) -> None:
        """Start over when the board turns out to be another one than was looked for."""
        if board != self._board:
            self._start(board)

    def set_ground_plane(self, board_on_ground: BoardOnGround) -> None:
        """The board lay on the ground there. That counts more than any time it lies still."""
        self._board_on_ground = board_on_ground
        self._ground_is_new = True

    def _start(self, board: CharucoBoardDefinition) -> None:
        corners_mm = board.corner_positions_board_frame
        self._board = board
        self._log = DetectionLog(board=board, camera_ids=self._ids)
        self._traces = [CornerTrace(image_size=size) for size in self._image_sizes]
        self._still = StillBoard(board_corners_mm=corners_mm, square_length_mm=board.square_length_mm)
        self._calibration = LiveCalibration(board_corners_mm=corners_mm, image_sizes=self._image_sizes)
        self._lens: Future[LensResult] | None = None
        self._ground_from_frames = 0
        self._ground_is_new = False
        self._sees_board = np.zeros(len(self._ids), dtype=bool)
        self._board_seen = False
        self._errors_px = np.full((len(self._ids), 2), np.nan)
        self._position_estimates = [b""] * len(self._ids)
        self._problem: str | None = None

    @property
    def recognized_board(self) -> CharucoBoardDefinition | None:
        return self._board if self._board_seen else None

    @property
    def _ground_is_set(self) -> bool:
        return self._board_on_ground is not None and self._board_on_ground.fits(self._board)

    def update(
        self, *, frame_number: int, observations: Mapping[CameraIdString, Observation | None],
    ) -> LiveEstimate | None:
        """Take in one frame. Returns the camera estimate whenever it changed."""
        corners_px = np.full((len(self._ids), self._board.n_corners, 2), np.nan)
        for index, camera_id in enumerate(self._ids):
            observation = observations.get(camera_id)
            if observation is not None and self._log.add(
                camera_id=camera_id, frame_number=frame_number, observation=observation,
            ):
                keypoints = observation.stages[CHARUCO_STAGE_NAME].keypoints
                corners_px[index] = keypoints.xyz[:self._board.n_corners, :2]
                self._traces[index].add(corners_px[index])
        self._sees_board = np.isfinite(corners_px[..., 0]).sum(axis=1) >= MIN_CORNERS
        self._board_seen = self._board_seen or bool(self._sees_board.any())
        self._still.add_frame(frame_number=frame_number, corners_px=corners_px)
        moved_on = self._calibration.add_frame(corners_px)
        if self._problem is not None:
            return None
        try:
            return self._estimate(moved_on)
        except Exception as error:
            logger.exception("The live camera estimate stopped; the recording goes on without it")
            self._problem = str(error)
            return None

    def _estimate(self, changed: bool) -> LiveEstimate | None:
        if self._lens is not None and self._lens.done():
            self._calibration.use_lens(self._lens.result())
            self._lens, changed = None, True
        if self._lens is None and (job := self._calibration.next_lens_job()) is not None:
            self._lens = self._executor.submit(job.solve)
        if self._ground_is_set:
            ground_corners_px = self._board_on_ground.pixels(camera_ids=self._ids)
            changed, self._ground_is_new = changed or self._ground_is_new, False
        else:
            ground_corners_px = self._still.longest_still_corners_px if self._align_to_ground_plane else None
            if ground_corners_px is not None and self._still.longest_still_frames >= 1.5 * self._ground_from_frames:
                changed = True
        if not changed:
            return None
        self._ground_from_frames = self._still.longest_still_frames if ground_corners_px is not None else 0
        before = invert_poses(self._calibration.world_to_camera)[:, :3, 3]
        self._calibration.place_cameras(still_corners_px=ground_corners_px)
        after = invert_poses(self._calibration.world_to_camera)[:, :3, 3]
        self._errors_px = self._calibration.errors_px()
        self._position_estimates = [
            self._calibration.position_estimates(index).astype("<f4").tobytes() for index in range(len(self._ids))
        ]
        if not self._calibration.placed.any():
            return None
        return LiveEstimate(
            cameras=self._placed_cameras(),
            moved_far=not np.allclose(before, after, rtol=0, atol=FAR_MM, equal_nan=True),
        )

    def _placed_cameras(self) -> tuple[CameraModel, ...]:
        cameras = []
        for index in np.flatnonzero(self._calibration.placed):
            pose, camera_id = self._calibration.world_to_camera[index], self._ids[index]
            extrinsics = CameraExtrinsics.from_rodrigues(rvec=cv2.Rodrigues(pose[:3, :3])[0].ravel(), tvec=pose[:3, 3])
            cameras.append(CameraModel(
                id=camera_id, index=self._camera_indices[camera_id], image_size=self._image_sizes[index],
                intrinsics=self._calibration.lenses[index], extrinsics=extrinsics,
                world_position=extrinsics.world_position, world_orientation=extrinsics.world_orientation,
            ))
        return tuple(cameras)

    def _error_px(self, index: int, column: int) -> float | None:
        value = float(self._errors_px[index, column])
        return value if np.isfinite(value) else None

    def status(self) -> CalibrationCaptureStatus:
        placed, shared, pairs = self._calibration.placed, self._calibration.shared_views, self._calibration.pair_views
        return CalibrationCaptureStatus(
            board=CapturedBoard(
                squares_x=self._board.squares_x, squares_y=self._board.squares_y,
                square_length_mm=self._board.square_length_mm, seen=self._board_seen,
            ),
            cameras=tuple(
                CapturedCamera(
                    id=camera_id, sees_board=bool(self._sees_board[index]), shared_views=int(shared[index]),
                    placed=bool(placed[index]), trace=self._traces[index].image(),
                    position_estimates=self._position_estimates[index],
                    median_error_px=self._error_px(index, 0), p90_error_px=self._error_px(index, 1),
                )
                for index, camera_id in enumerate(self._ids)
            ),
            pairs=tuple(
                CameraPairViews(camera_ids=(self._ids[a], self._ids[b]), shared_views=int(pairs[a, b]))
                for a, b in combinations(range(len(self._ids)), 2)
            ),
            ground_plane=CapturedGroundPlane(
                still_frames=self._still.still_frames, longest_still_frames=self._still.longest_still_frames,
                needed_frames=MIN_STILL_FRAMES, applied=self._calibration.on_ground_plane, set_by_user=self._ground_is_set,
            ) if self._align_to_ground_plane or self._ground_is_set else None,
            problem=self._problem,
        )

    def save_detections(self) -> Path:
        return self._log.save(recording_info=self.recording_info)

    def close(self) -> None:
        self._executor.shutdown(wait=False, cancel_futures=True)
