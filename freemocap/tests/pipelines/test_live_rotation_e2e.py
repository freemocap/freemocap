"""Live camera rotation during realtime processing resets geometry state cleanly without crashing."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import pytest
from skellycam.core.camera.config.image_rotation_types import RotationTypes
from skellycam.core.ipc.process_management.managed_worker import WorkerMode
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellytracker.core.tracker.tracker_state import TrackerState

from freemocap.core.pipeline.posthoc.video_group_helper import VideoGroupHelper
from freemocap.core.pipeline.realtime.camera_node_config import CameraNodeConfig
from freemocap.core.pipeline.realtime.realtime_aggregator_node_config import RealtimeAggregatorNodeConfig
from freemocap.core.pipeline.realtime.realtime_pipeline_config import RealtimePipelineConfig
from freemocap.core.tasks.calibration.anipose_calibration.run_anipose_calibration import run_anipose_calibration
from freemocap.core.tasks.calibration.shared.calibration_result import CalibrationResult
from freemocap.core.tracking.tracker_factory import build_charuco_tracker
from freemocap.tests.pipelines.mocks.realtime_driver import drive_realtime_lockstep
from freemocap.tests.pipelines.test_calibration_cache_e2e import replayed_pipeline

BOARD_FRAMES = 74
ROTATE_AT_FRAME = 100
TOTAL_FRAMES = 175


@pytest.fixture(scope="module")
def calibration(synchronized_videos_dir, charuco_board_7x5, tmp_path_factory) -> CalibrationResult:
    group = VideoGroupHelper.from_video_folder_path(synchronized_videos_dir)
    metadata, paths = group.video_metadata_by_id, [video.video_path for video in group.videos.values()]
    group.close()

    def detections(path: Path) -> list:
        tracker, video = build_charuco_tracker(charuco_board_7x5)[0], cv2.VideoCapture(str(path))
        return [tracker.process_image(video.read()[1], frame, TrackerState())[0] for frame in range(BOARD_FRAMES)]

    with ThreadPoolExecutor(len(paths)) as pool:
        per_camera = list(pool.map(detections, paths))
    return run_anipose_calibration(
        charuco_observations_by_frame=[dict(zip(metadata, frame, strict=True)) for frame in zip(*per_camera, strict=True)],
        board=charuco_board_7x5, video_metadata=metadata,
        recording_info=RecordingInfo(recording_name="board", recording_directory=str(tmp_path_factory.mktemp("board"))),
    )[0]


@pytest.mark.e2e
@pytest.mark.parametrize(
    "initial_rotation",
    [RotationTypes.CLOCKWISE_90, RotationTypes.ROTATE_180],
    ids=["90deg_dimension_flip", "180deg_same_dimensions"],
)
def test_live_camera_rotation_resets_matching_and_recovers_cleanly(
    initial_rotation: RotationTypes,
    calibration: CalibrationResult,
    synchronized_videos_dir: Path,
    charuco_board_7x5,
    tmp_path: Path,
) -> None:
    calibration_path = tmp_path / "calibration.toml"
    calibration.save_toml(calibration_path)
    config = RealtimePipelineConfig(
        camera_node_config=CameraNodeConfig(
            worker_mode=WorkerMode.THREAD,
            detector_type="rtmpose",
            charuco_board=charuco_board_7x5,
        ),
        aggregator_config=RealtimeAggregatorNodeConfig(
            calibration_toml_path=str(calibration_path),
            triangulation_enabled=True,
        ),
        use_centralized_inference=True,
        log_pipeline_times=False,
    )

    with replayed_pipeline(synchronized_videos_dir, config) as (pipeline, group):
        target_camera = group.camera_ids[1]
        group.set_camera_rotation(target_camera, initial_rotation)

        def maybe_unrotate(frame_index: int, _pipeline) -> None:
            if frame_index == ROTATE_AT_FRAME:
                group.set_camera_rotation(target_camera, RotationTypes.NO_ROTATION)

        outputs = drive_realtime_lockstep(
            pipeline=pipeline,
            mock_group=group,
            num_frames=TOTAL_FRAMES,
            per_frame_timeout=60.0,
            startup_timeout=600.0,
            before_frame=maybe_unrotate,
        ).outputs
        assert pipeline.failure is None

    before = outputs[ROTATE_AT_FRAME - 1].camera_node_outputs[target_camera]
    after = outputs[ROTATE_AT_FRAME].camera_node_outputs[target_camera]
    assert before.image_rotation == initial_rotation.value
    assert after.image_rotation == RotationTypes.NO_ROTATION.value
    if initial_rotation is RotationTypes.CLOCKWISE_90:
        assert before.image_size == (after.image_size[1], after.image_size[0])
    else:
        assert before.image_size == after.image_size

    # After resetting on the rotation boundary, live reprojection check must recover to low error.
    assert outputs[ROTATE_AT_FRAME].calibration_check is None
    final_check = outputs[-1].calibration_check
    assert final_check is not None
    assert not final_check.is_high
    assert final_check.reprojection_error_px < 8.0
