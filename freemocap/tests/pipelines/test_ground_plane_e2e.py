"""One click on the live pipeline, with the reference recording as its cameras: the board, wherever it is shown at that
moment, is the ground plane from then on."""

import asyncio

import numpy as np
import pytest
from skellycam.core.recorders.videos.recording_info import RecordingInfo

from freemocap.core.pipeline.realtime.realtime_pipeline import RealtimePipeline
from freemocap.core.tasks.calibration.calibration_task_config import PosthocCalibrationPipelineConfig
from freemocap.core.tasks.calibration.shared.board_on_ground import ground_plane_of
from freemocap.core.tasks.calibration.shared.calibration_result import CalibrationResult
from freemocap.tests.pipelines.mocks.realtime_driver import drive_realtime_lockstep
from freemocap.tests.pipelines.test_calibration_cache_e2e import board_only, replayed_pipeline
from freemocap.tests.pipelines.test_live_check_e2e import calibration  # noqa: F401 -- a fixture

CLICKED_AT, RECORDS_AT, STOPS_AT = 30, 34, 66  # the board is in view from frame 7 to 67


@pytest.mark.e2e
def test_the_calibration_in_use_and_the_next_one_stand_on_the_board(
    calibration, synchronized_videos_dir, charuco_board_7x5, tmp_path,  # noqa: F811
) -> None:
    path = tmp_path / "walk_camera_calibration.toml"
    calibration.save_toml(path)
    config = board_only(charuco_board_7x5)
    config.aggregator_config.calibration_toml_path = str(path)
    recording = RecordingInfo(recording_directory=str(tmp_path), recording_name="next")
    answers = []

    def follow(frame: int, live: RealtimePipeline) -> None:
        if frame == 0:
            live.update_config(live.settings, board_only=True)
        elif frame == CLICKED_AT:
            answers.append(asyncio.run(live.set_ground_plane()))
        elif frame == RECORDS_AT:
            live.begin_calibration_capture(recording_info=recording, config=PosthocCalibrationPipelineConfig(
                board_mode="explicit", charuco_board=charuco_board_7x5, alignment_method=None))

    with replayed_pipeline(synchronized_videos_dir, config) as (pipeline, group):
        outputs = drive_realtime_lockstep(
            pipeline=pipeline, mock_group=group, num_frames=STOPS_AT, per_frame_timeout=30.0, before_frame=follow).outputs
        assert pipeline.failure is None

    clicked, = answers
    saved = CalibrationResult.load_toml(path)
    assert clicked.kept_calibration is None and clicked.calibration.path == path
    assert saved.aligned and len(saved.transformation_history) == len(calibration.transformation_history) + 1
    ids = [camera.id for camera in saved.cameras]
    placed = ground_plane_of(cameras=saved.cameras, corners_px=clicked.board_on_ground.pixels(camera_ids=ids), board=charuco_board_7x5)
    np.testing.assert_allclose(placed.origin, 0, atol=0.01)
    np.testing.assert_allclose(placed.rotation_matrix, np.eye(3), atol=1e-5)
    # What is drawn is what is saved, from the next frame on.
    drawn = {binding.live_camera_id: binding.camera_model.world_position for binding in outputs[CLICKED_AT].calibration_bindings}
    np.testing.assert_allclose([drawn[camera.id] for camera in saved.cameras], [camera.world_position for camera in saved.cameras])

    ground = outputs[-1].calibration_capture.ground_plane
    assert ground.set_by_user and ground.applied
    # The estimate of the recording has seen a second of other frames, and as many lens solves as this computer had time for.
    estimated = {binding.live_camera_id: binding.camera_model.world_position
                 for binding in outputs[-1].calibration_bindings if binding.camera_model is not None}
    assert set(estimated) == set(ids)
    for camera in saved.cameras:
        assert np.linalg.norm(estimated[camera.id] - camera.world_position) < 0.3 * np.linalg.norm(camera.world_position)
