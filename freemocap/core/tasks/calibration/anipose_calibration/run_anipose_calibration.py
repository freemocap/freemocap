"""Run anipose-based camera calibration using shared CameraModel types throughout.

Accepts the shared CharucoBoardDefinition and returns a CalibrationResult.
"""

import logging
import time
from collections.abc import Callable
from itertools import combinations
from pathlib import Path

import numpy as np
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellycam.core.types.type_overloads import CameraIdString
from skellytracker.core.data_primitives.observation import Observation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.pipeline.posthoc.video_group_helper import VideoMetadata
from freemocap.core.tasks.calibration.anipose_calibration.helpers.anipose_calibration_helpers import (
    pin_camera_zero_to_origin,
    set_charuco_board_as_groundplane,
)
from freemocap.core.tasks.calibration.anipose_calibration.helpers.bundle_adjust import (
    calibrate_cameras_from_rows,
)
from freemocap.core.tasks.calibration.shared.board_on_ground import BoardOnGround
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tasks.calibration.shared.calibration_metadata import (
    CameraPairSharedViews,
    CameraReprojectionError,
    CameraSharedViews,
)
from freemocap.core.tasks.calibration.shared.calibration_result import CalibrationResult
from freemocap.core.tasks.calibration.shared.calibration_transform import CalibrationTransform
from freemocap.core.tasks.calibration.charuco_board.charuco_observation_aggregator import CharucoObservationAggregator
from freemocap.core.tasks.calibration.shared.groundplane_alignment import GroundPlaneResult
from freemocap.core.tasks.calibration.shared.shared_views import MIN_CORNERS, count_shared_views
from freemocap.core.tracking.observation_buffer import ObservationBuffer
from freemocap.core.tracking.tracker_factory import CHARUCO_STAGE_NAME

logger = logging.getLogger(__name__)


def _sees_board(observation: Observation, board: CharucoBoardDefinition) -> bool:
    stage = observation.stages.get(CHARUCO_STAGE_NAME)
    if stage is None or stage.keypoints is None:
        return False
    return int(np.count_nonzero(stage.keypoints.visibility[:board.n_corners] > 0)) >= MIN_CORNERS


def run_anipose_calibration(
    *,
    charuco_observations_by_frame: list[dict[CameraIdString, Observation]],
    board: CharucoBoardDefinition,
    video_metadata: dict[CameraIdString, VideoMetadata],
    recording_info: RecordingInfo,
    pin_camera_0_to_origin: bool = True,
    use_charuco_as_groundplane: bool = True,
    board_on_ground: BoardOnGround | None = None,
    on_error_px: Callable[[float], None] | None = None,
) -> tuple[CalibrationResult, GroundPlaneResult | None]:
    """Run anipose calibration from charuco observations."""
    t_start = time.perf_counter()

    cameras: list[CameraModel] = [
        CameraModel(
            id=camera_id,
            index=camera_index,
            image_size=(video_meta.width, video_meta.height),
            intrinsics=CameraIntrinsics.from_image_size(
                width=video_meta.width, height=video_meta.height
            ),
            extrinsics=CameraExtrinsics.identity(),
        )
        for camera_index, (camera_id, video_meta) in enumerate(video_metadata.items())
    ]

    logger.info(
        f"Starting Anipose calibration with "
        f"{len(charuco_observations_by_frame)} frames of charuco observations"
    )

    charuco_observation_aggregator: CharucoObservationAggregator | None = None
    for charuco_observations_by_camera in charuco_observations_by_frame:
        if charuco_observation_aggregator is None:
            charuco_observation_aggregator = CharucoObservationAggregator.from_charuco_observation_payload(
                charuco_observations_by_camera=charuco_observations_by_camera,
                anipose_camera_ordering=[cam.id for cam in cameras],
            )
        else:
            charuco_observation_aggregator.add_observations(charuco_observations_by_camera)

    if charuco_observation_aggregator is None:
        raise ValueError("No charuco observations were provided for calibration")

    all_camera_rows = charuco_observation_aggregator.to_anipose_rows(
        n_corners=board.n_corners, board_def=board
    )
    logger.info(f"Aggregated charuco observations for {len(all_camera_rows)} cameras")

    solved = calibrate_cameras_from_rows(
        cameras=cameras,
        all_rows=all_camera_rows,
        board=board,
        on_error_px=on_error_px,
    )
    error = float(np.nanmedian(solved.corner_errors_px))
    camera_errors = [
        CameraReprojectionError.from_corner_errors(camera_id=camera.id, errors_px=errors)
        for camera, errors in zip(cameras, solved.corner_errors_px)
    ]
    shared_views, pair_views = count_shared_views(np.array([
        [_sees_board(frame[camera.id], board) for camera in cameras] for frame in charuco_observations_by_frame
    ]))

    if pin_camera_0_to_origin:
        cameras = pin_camera_zero_to_origin(cameras)
        logger.info("Pinned camera 0 to origin")

    ground_plane_result: GroundPlaneResult | None = None
    if use_charuco_as_groundplane:
        observation_buffers: dict[CameraIdString, ObservationBuffer] = {
            camera_id: ObservationBuffer()
            for camera_id in charuco_observations_by_frame[0].keys()
        }
        for charuco_observations_by_camera in charuco_observations_by_frame:
            for camera_id, buf in observation_buffers.items():
                buf.add_observation(charuco_observations_by_camera[camera_id])

        cameras, groundplane_success, ground_plane_result = set_charuco_board_as_groundplane(
            observation_buffers=observation_buffers,
            cameras=cameras,
            board=board,
            recording_folder_path=Path(recording_info.full_recording_path),
            board_on_ground=board_on_ground,
        )
        if groundplane_success.success:
            logger.info("Successfully set charuco board as groundplane")
        else:
            logger.warning(f"Failed to set groundplane: {groundplane_success.error}")

    elapsed = time.perf_counter() - t_start

    result = CalibrationResult(
        cameras=cameras,
        board=board,
        reprojection_error_px=error,
        camera_reprojection_errors=camera_errors,
        camera_shared_views=[
            CameraSharedViews(camera_id=camera.id, frames=int(frames)) for camera, frames in zip(cameras, shared_views)
        ],
        camera_pair_shared_views=[
            CameraPairSharedViews(camera_ids=(cameras[a].id, cameras[b].id), frames=int(pair_views[a, b]))
            for a, b in combinations(range(len(cameras)), 2)
        ],
        initial_cost=0.0,
        final_cost=error,
        n_iterations=0,
        time_seconds=elapsed,
        n_observations_used=solved.observations_used,
        n_observations_rejected=solved.observations_rejected,
        aligned=groundplane_success.success if use_charuco_as_groundplane else False,
        alignment_method=ground_plane_result.method if ground_plane_result is not None else None,
        alignment_recording_id=recording_info.recording_name if ground_plane_result is not None else None,
        alignment_result=ground_plane_result,
        transformation_history=(
            [CalibrationTransform.from_ground_plane(result=ground_plane_result)]
            if ground_plane_result is not None else []
        ),
    )
    return result, ground_plane_result
