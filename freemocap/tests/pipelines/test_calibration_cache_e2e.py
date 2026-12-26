"""The live pipeline on the reference recording: board detections frame by frame, and a calibration recorded from it.

Aligning kept detections with the recorded videos is covered by test_calibration_cache_alignment, calibrating a recording
by reference_recordings/test_fresh_posthoc.
"""
import asyncio
import multiprocessing
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import cv2
import numpy as np
import pytest
from skellycam.core.ipc.process_management.managed_worker import WorkerMode
from skellycam.core.ipc.process_management.worker_registry import WorkerRegistry
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition
from skellytracker.core.tracker.tracker_state import TrackerState

from freemocap.core.pipeline.inference_service import InferenceService
from freemocap.core.pipeline.posthoc.video_node import _load_cache_by_connection_frame
from freemocap.core.pipeline.realtime.realtime_pipeline import RealtimePipeline
from freemocap.core.pipeline.realtime.camera_node_config import CameraNodeConfig
from freemocap.core.pipeline.realtime.realtime_aggregator_node_config import RealtimeAggregatorNodeConfig
from freemocap.core.pipeline.realtime.realtime_pipeline_config import RealtimePipelineConfig
from freemocap.core.pipeline.realtime.realtime_pipeline_manager import RealtimePipelineManager
from freemocap.core.pipeline.realtime.capture_group import CaptureGroup
from freemocap.core.tasks.calibration.calibration_task_config import PosthocCalibrationPipelineConfig
from freemocap.core.tracking.tracker_factory import build_charuco_tracker
from freemocap.tests.pipelines.mocks.mock_camera_group import MockCameraGroup
from freemocap.tests.pipelines.mocks.realtime_driver import drive_realtime_lockstep


@contextmanager
def replayed_pipeline(
    synchronized_videos_dir: Path, config: RealtimePipelineConfig,
) -> Iterator[tuple[RealtimePipeline, MockCameraGroup]]:
    flag = multiprocessing.Value("b", False)
    registry = WorkerRegistry(global_kill_flag=flag, worker_mode=WorkerMode.THREAD)
    service = InferenceService(worker_registry=registry)
    manager = RealtimePipelineManager(worker_registry=registry, inference_service=service)
    group = None
    try:
        registry.start_heartbeat()
        group = MockCameraGroup.create(
            synchronized_videos_dir=synchronized_videos_dir, global_kill_flag=flag,
        )
        service.start()
        yield manager.create_pipeline(camera_group=CaptureGroup(group, flag), pipeline_config=config), group
    finally:
        try:
            manager.shutdown()
        finally:
            try:
                service.close()
            finally:
                try:
                    registry.shutdown_all()
                finally:
                    if group is not None:
                        group.close()
        assert not registry.alive_workers, "Realtime workers survived shutdown"


def board_only(board: CharucoBoardDefinition) -> RealtimePipelineConfig:
    return RealtimePipelineConfig(
        camera_node_config=CameraNodeConfig(
            worker_mode=WorkerMode.THREAD,
            charuco_tracking_enabled=True,
            skeleton_tracking_enabled=False,
            charuco_board=board,
        ),
        aggregator_config=RealtimeAggregatorNodeConfig(
            triangulation_enabled=False, skeleton_fitting_enabled=False,
            center_of_mass_enabled=False,
        ),
        use_centralized_inference=False, log_pipeline_times=False,
    )


@pytest.mark.e2e
def test_realtime_charuco_observations_preserve_recording_frames(
    synchronized_videos_dir, charuco_board_7x5,
):
    with replayed_pipeline(synchronized_videos_dir, board_only(charuco_board_7x5)) as (pipeline, group):
        assert group.frame_count == 222
        assert len(group.camera_ids) == 3
        result = drive_realtime_lockstep(
            pipeline=pipeline, mock_group=group, num_frames=group.frame_count,
            per_frame_timeout=30.0,
        )
        assert result.frames_written == result.frames_processed == 222
        assert [output.frame_number for output in result.outputs] == list(range(222))
        assert pipeline.failure is None
        detections = dict.fromkeys(group.camera_ids, 0)
        for output in result.outputs:
            assert set(output.camera_node_outputs) == set(group.camera_ids)
            assert output.calibration_capture is None
            for camera_id, camera in output.camera_node_outputs.items():
                assert camera.frame_number == output.frame_number
                assert camera.skeleton_observation is None
                observation = camera.charuco_observation
                if observation is None:
                    continue
                assert observation.frame_number == output.frame_number
                stage = observation.stages.get("charuco")
                if stage is not None and stage.keypoints is not None:
                    assert stage.keypoints.names == charuco_board_7x5.all_point_names
                    if np.isfinite(stage.keypoints.xyz[:, :2]).all(axis=1).any():
                        detections[camera_id] += 1
        assert all(count > 0 for count in detections.values()), detections


STARTS_AT, STOPS_AT, FRAMES = 3, 70, 74  # the board is in view from frame 7 to 67


@pytest.mark.e2e
def test_a_calibration_recording_is_followed_live(synchronized_videos_dir, charuco_board_7x5, tmp_path):
    """AUTO starts from the 5x3 board and has to find out that this recording shows the 7x5 one."""
    recording = RecordingInfo(recording_directory=str(tmp_path), recording_name="calibration")
    auto = PosthocCalibrationPipelineConfig(
        charuco_board=CharucoBoardDefinition(squares_x=5, squares_y=3, square_length_mm=58.0), alignment_method="charuco")
    config = board_only(CharucoBoardDefinition.create_letter_size_5x3())
    with replayed_pipeline(synchronized_videos_dir, config) as (pipeline, group):
        found = []

        def record(frame: int, live: RealtimePipeline) -> None:
            if frame == STARTS_AT:
                live.begin_calibration_capture(recording_info=recording, config=auto)
            elif frame == STOPS_AT:
                found.append(asyncio.run(live.finish_calibration_capture(recording_info=recording)))

        outputs = drive_realtime_lockstep(
            pipeline=pipeline, mock_group=group, num_frames=FRAMES, per_frame_timeout=30.0, before_frame=record,
        ).outputs
        assert pipeline.failure is None and pipeline.config == config
        camera_ids = tuple(group.camera_ids)

    assert found == [charuco_board_7x5]
    captured = [output.frame_number for output in outputs if output.calibration_capture is not None]
    assert captured == list(range(captured[0], STOPS_AT)) and captured[0] <= STARTS_AT + 1

    last = outputs[STOPS_AT - 1]
    status = last.calibration_capture
    assert (status.board.squares_x, status.board.squares_y, status.board.seen) == (7, 5, True)
    assert tuple(camera.id for camera in status.cameras) == camera_ids and status.problem is None
    # Counted in the videos: 29, 30 and 50 frames once the board is recognized, which takes at most one of them.
    for camera, expected in zip(status.cameras, (29, 30, 50)):
        assert expected - 3 <= camera.shared_views <= expected
        assert camera.placed and camera.median_error_px < 5
    assert (status.ground_plane.longest_still_frames, status.ground_plane.applied) == (1, False)
    # The same cameras are what the frame is triangulated and drawn with.
    assert {binding.match_kind for binding in last.calibration_bindings} == {"estimated"}
    assert any("charuco_board" in output.reconstructions for output in outputs[:STOPS_AT])
    assert all(binding.match_kind != "estimated" for binding in outputs[-1].calibration_bindings)

    # What was kept is what detecting the same video frames again finds.
    detector = PosthocCalibrationPipelineConfig(board_mode="explicit", charuco_board=charuco_board_7x5).detector_config
    tracker = build_charuco_tracker(charuco_board_7x5)[0]
    for camera_id in camera_ids:
        kept = _load_cache_by_connection_frame(
            recording_path=Path(recording.full_recording_path), camera_id=camera_id, detector_config=detector)
        assert set(range(captured[0] + 10, STOPS_AT)) <= set(kept) <= set(captured)
        video = cv2.VideoCapture(str(synchronized_videos_dir / camera_id))
        for frame in range(FRAMES):
            image = video.read()[1]
            if frame in (20, 40, 60):
                fresh = tracker.process_image(image, frame, TrackerState())[0]
                np.testing.assert_array_equal(kept[frame].stages["charuco"].keypoints.xyz,
                                              fresh.stages["charuco"].keypoints.xyz)
        video.release()
