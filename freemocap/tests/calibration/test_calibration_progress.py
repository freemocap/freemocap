"""A calibration job tells what it is doing: which camera's video is how far, and how the solver brings the error down."""

import contextlib
import io
import multiprocessing
from multiprocessing import Value
from pathlib import Path
from unittest.mock import Mock

import numpy as np
import pytest
from skellycam.core.recorders.videos.recording_info import RecordingInfo

from freemocap.core.pipeline.abcs.pipeline_ipc import PipelineIPC
from freemocap.core.pipeline.posthoc.calibration_progress import CalibrationProgress, CalibrationStep
from freemocap.core.pipeline.posthoc.pipeline_phases import AggregatorPhase, CalibrationStage, PosthocPipelineType
from freemocap.core.pipeline.posthoc.posthoc_aggregation_node import PosthocAggregationNode
from freemocap.core.pipeline.posthoc.progress_messages import AggregatorNodeProgressMessage, OperationProgressSnapshot
from freemocap.core.pipeline.posthoc.video_group_helper import VideoMetadata
from freemocap.core.tasks.calibration.anipose_calibration.run_anipose_calibration import run_anipose_calibration
from freemocap.core.types.type_overloads import TopicPublicationQueue
from freemocap.pubsub.pubsub_topics import VideoNodeOutputMessage
from freemocap.tests.calibration.simulated_rig import BOARD, IMAGE_SIZE, board_observation, simulated_recording
from freemocap.tests.test_video_node_order import observation

FRAMES = 100


def statuses(operations: tuple[OperationProgressSnapshot, ...]) -> list[str]:
    assert [operation.operation_id for operation in operations] == [step.value for step in CalibrationStep]
    return [operation.status for operation in operations]


def test_before_the_videos_are_open_the_first_step_runs_without_a_count() -> None:
    detect, solve, save = CalibrationProgress().operations()
    assert statuses((detect, solve, save)) == ["running", "waiting", "waiting"]
    assert (detect.completed, detect.total, detect.items, detect.elapsed_seconds) == (None, None, (), None)


def run_aggregator(tmp_path: Path, *, fails: bool = False) -> list[AggregatorNodeProgressMessage]:
    outputs, published = multiprocessing.Queue(), []
    outputs.cancel_join_thread()
    messages = Mock(spec=TopicPublicationQueue)
    messages.put.side_effect = published.append
    for frame in range(FRAMES):
        for camera_id in ("a", "b"):
            outputs.put(VideoNodeOutputMessage(camera_id=camera_id, frame_number=frame, observation=observation(frame)))

    def solve(*, reporter, **_) -> None:
        reporter.report(stage=CalibrationStage.RUNNING_SOLVER, detail="Running anipose solver")
        for error in (7.5, 1.25, 0.5):
            reporter.report(stage=CalibrationStage.RUNNING_SOLVER, reprojection_error_px=error)
        if fails:
            raise ValueError("no board")
        reporter.report(stage=CalibrationStage.SAVING_CALIBRATION, detail="Saving calibration result")

    video = dict(width=64, height=48, fps=30.0, frame_count=FRAMES, fourcc="", duration_seconds=1.0, end_frame=FRAMES)
    PosthocAggregationNode._run(
        aggregation_task_fn=solve, pipeline_id="job", pipeline_type=PosthocPipelineType.CALIBRATION,
        recording_info=RecordingInfo(recording_directory=str(tmp_path), recording_name="walk"),
        video_metadata={camera_id: VideoMetadata(file_path=tmp_path / f"{camera_id}.mp4", **video) for camera_id in ("a", "b")},
        ipc=Mock(spec=PipelineIPC, should_continue=True), shutdown_self_flag=Value("b", False),
        video_node_output_subscription=outputs, aggregator_progress_pub=messages,
        aggregation_finished=multiprocessing.Event())
    return published


def test_the_job_counts_the_frames_of_each_camera_and_shows_the_error_fall(tmp_path: Path) -> None:
    messages = run_aggregator(tmp_path)
    detecting = [message.operations[0] for message in messages if message.phase == AggregatorPhase.COLLECTING_CAMERA_OUTPUT]
    assert (detecting[0].completed, detecting[0].total, detecting[0].unit) == (0, 2 * FRAMES, "frames")
    halfway = next(operation for operation in detecting if operation.completed >= FRAMES)
    assert [(item.label, item.total) for item in halfway.items] == [("a", FRAMES), ("b", FRAMES)]
    assert all(abs(item.completed - FRAMES / 2) <= 2 for item in halfway.items)

    solving = [message.operations for message in messages if message.phase == CalibrationStage.RUNNING_SOLVER]
    assert all(statuses(operations) == ["complete", "running", "waiting"] for operations in solving)
    assert solving[0][0].completed == 2 * FRAMES and solving[0][1].measure is None
    measured = solving[-1][1].measure
    assert (measured.label, measured.unit, measured.values) == ("Reprojection error", "px", (7.5, 1.25, 0.5)), "every message has it all"

    assert statuses(messages[-2].operations) == ["complete", "complete", "running"]
    assert messages[-1].phase == AggregatorPhase.COMPLETE
    assert statuses(messages[-1].operations) == ["complete"] * 3
    assert messages[-1].operations[1].measure.values[-1] == 0.5


def test_a_failure_says_which_step_it_was(tmp_path: Path) -> None:
    last = run_aggregator(tmp_path, fails=True)[-1]
    assert last.phase == AggregatorPhase.FAILED and "no board" in last.detail
    assert statuses(last.operations) == ["complete", "failed", "waiting"]


def test_the_solver_tells_the_error_after_every_step(tmp_path: Path) -> None:
    recording, names, steps = simulated_recording(cameras=5, waved=200), "abcde", []
    frames = [{name: board_observation(frame_number=frame, corners_px=recording.corners_px[camera, frame])
               for camera, name in enumerate(names)} for frame in range(200)]
    video = VideoMetadata(file_path=tmp_path / "video.mp4", width=IMAGE_SIZE[0], height=IMAGE_SIZE[1], fps=30.0,
                          frame_count=200, fourcc="", duration_seconds=6.7, end_frame=200)
    with contextlib.redirect_stdout(io.StringIO()):
        result, _ = run_anipose_calibration(
            charuco_observations_by_frame=frames, board=BOARD, video_metadata=dict.fromkeys(names, video),
            recording_info=RecordingInfo(recording_directory=str(tmp_path), recording_name="walk"),
            use_charuco_as_groundplane=False, on_error_px=steps.append)
    assert len(steps) > 3 and np.isfinite(steps).all()
    assert steps[-1] < 0.8 * steps[0]
    assert steps[-1] == pytest.approx(result.reprojection_error_px, rel=0.2)
