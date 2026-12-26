"""The live pipeline on the reference recording says whether its calibration still fits, and which camera to nudge."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import pytest
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellytracker.core.tracker.tracker_state import TrackerState

from freemocap.core.pipeline.posthoc.video_group_helper import VideoGroupHelper
from freemocap.core.tasks.calibration.anipose_calibration.run_anipose_calibration import run_anipose_calibration
from freemocap.core.tasks.calibration.live_check import live_check
from freemocap.core.tasks.calibration.shared.calibration_result import CalibrationResult
from freemocap.core.tracking.tracker_factory import build_charuco_tracker
from freemocap.tests.calibration.test_camera_turns import turned
from freemocap.tests.pipelines.mocks.realtime_driver import drive_realtime_lockstep
from freemocap.tests.pipelines.test_calibration_cache_e2e import board_only, replayed_pipeline

FRAMES = 74  # the board is in view from frame 7 to 67


@pytest.fixture(scope="module")
def calibration(synchronized_videos_dir, charuco_board_7x5, tmp_path_factory) -> CalibrationResult:
    group = VideoGroupHelper.from_video_folder_path(synchronized_videos_dir)
    metadata, paths = group.video_metadata_by_id, [video.video_path for video in group.videos.values()]
    group.close()

    def detections(path: Path) -> list:
        tracker, video = build_charuco_tracker(charuco_board_7x5)[0], cv2.VideoCapture(str(path))
        return [tracker.process_image(video.read()[1], frame, TrackerState())[0] for frame in range(FRAMES)]

    with ThreadPoolExecutor(len(paths)) as pool:
        per_camera = list(pool.map(detections, paths))
    return run_anipose_calibration(
        charuco_observations_by_frame=[dict(zip(metadata, frame, strict=True)) for frame in zip(*per_camera, strict=True)],
        board=charuco_board_7x5, video_metadata=metadata,
        recording_info=RecordingInfo(recording_name="board", recording_directory=str(tmp_path_factory.mktemp("board"))),
    )[0]


@pytest.mark.e2e
@pytest.mark.parametrize("bump", [0.0, 3.0])
def test_the_live_view_says_whether_the_calibration_fits(
    bump: float, calibration, synchronized_videos_dir, charuco_board_7x5, tmp_path, monkeypatch,
) -> None:
    """The cameras stand still in the videos, so a turned camera in the calibration is one that was bumped since."""
    monkeypatch.setattr(live_check, "SAMPLE_INTERVAL_S", 0.0)
    monkeypatch.setattr(live_check, "CHECK_INTERVAL_S", 0.0)
    cameras = [turned(camera, up=bump) if index == 1 else camera for index, camera in enumerate(calibration.cameras)]
    path = tmp_path / "calibration.toml"
    calibration.model_copy(update={"cameras": cameras}).save_toml(path)
    config = board_only(charuco_board_7x5)
    config.aggregator_config.triangulation_enabled = True
    config.aggregator_config.calibration_toml_path = str(path)
    with replayed_pipeline(synchronized_videos_dir, config) as (pipeline, group):
        outputs = drive_realtime_lockstep(pipeline=pipeline, mock_group=group, num_frames=FRAMES, per_frame_timeout=30.0).outputs
        assert pipeline.failure is None
        camera_ids = tuple(group.camera_ids)
    checks = [output.calibration_check for output in outputs]
    assert checks[0] is None
    assert checks[-1].is_high == (bump > 0)
    if bump:
        nudge = checks[-1].nudges[0]
        assert nudge.camera_id == camera_ids[1]
        # The calibration has the camera looking higher than it does, so it has to be turned up.
        assert nudge.up_degrees == pytest.approx(bump, abs=0.5)
        assert nudge.reprojection_error_px < 1.5 < 3 < checks[-1].reprojection_error_px
    else:
        assert checks[-1].reprojection_error_px < 1
        assert set(checks[-1].checked_camera_ids) == set(camera_ids)
