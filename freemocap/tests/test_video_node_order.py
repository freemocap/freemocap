"""The calibration starts from what the live view found. Drawing it on the videos waits, not the other way round."""

import multiprocessing
from multiprocessing import Value
from multiprocessing.synchronize import Event
from pathlib import Path
from unittest.mock import Mock

import cv2
import numpy as np
import pytest
from skellytracker.core.data_primitives.observation import Observation

from freemocap.core.pipeline.posthoc import posthoc_aggregation_node, video_node as module
from freemocap.core.pipeline.posthoc.video_group_helper import VideoMetadata
from freemocap.pubsub.pubsub_topics import VideoNodeOutputMessage
from skellycam.core.recorders.videos.recording_info import RecordingInfo

FRAMES = 12


@pytest.fixture
def video(tmp_path: Path) -> Path:
    """Every frame is a grey of its own, so that an image tells which frame it is."""
    path = tmp_path / "recording" / "synchronized_videos" / "camera.mp4"
    path.parent.mkdir(parents=True)
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), 30.0, (64, 48))
    for frame in range(FRAMES):
        writer.write(np.full((48, 64, 3), 20 * frame, dtype=np.uint8))
    writer.release()
    return path


def observation(frame_number: int) -> Observation:
    return Observation(frame_number=frame_number, image_size=(48, 64), stages={})


def shown(image: np.ndarray) -> int:
    return round(float(image.mean()) / 20)


class Run:
    """The worker with a detector and a drawing that write down when they are used, and on which image."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, *, video: Path, live: set[int] | None, stop_after: int | None = None,
                 cannot_draw: bool = False, cannot_clean_up: bool = False, calibrated_after: int = 0,
                 stop_while_calibrating: bool = False) -> None:
        self.events: list[tuple[str, int]] = []
        stop = Value("b", False)

        def calibrated(timeout: float) -> bool:
            self.events.append(("wait", len(self.frames("wait"))))
            stop.value = stop_while_calibrating
            return len(self.frames("wait")) > calibrated_after

        def detect(image, frame_number, state):
            assert shown(image) == frame_number
            self.events.append(("detect", frame_number))
            return observation(frame_number), state

        def publish(message: VideoNodeOutputMessage) -> None:
            self.events.append(("publish", message.frame_number))
            if stop_after is not None and message.frame_number == stop_after:
                stop.value = True

        def draw(*, image, observation, annotator) -> None:
            if cannot_draw:
                raise PermissionError("the video is open in Blender")
            assert shown(image) == observation.frame_number
            self.events.append(("draw", observation.frame_number))

        self.output = Mock(write_frame=Mock(side_effect=draw),
                           close=Mock(side_effect=PermissionError("cannot delete the rest") if cannot_clean_up else None))
        self.progress = Mock(spec=module.TopicPublicationQueue)
        self.ipc = Mock(spec=module.PipelineIPC, should_continue=True)
        monkeypatch.setattr(module, "build_configured_tracker", Mock(return_value=Mock(process_image=Mock(side_effect=detect))))
        monkeypatch.setattr(module, "build_observation_annotator", Mock())
        monkeypatch.setattr(module, "_build_recording_frame_cache", Mock(
            return_value=None if live is None else {frame: observation(frame) for frame in live}))

        class Output:
            def __new__(cls, request):  # noqa: ARG004
                return self.output
        monkeypatch.setattr(module, "AnnotationVideoOutput", Output)
        module.VideoNode._run(
            camera_id="camera", video_path=video, detector_config=Mock(spec=module.TrackerConfig), ipc=self.ipc,
            video_output_pub=Mock(spec=module.TopicPublicationQueue, put=Mock(side_effect=publish)),
            video_progress_pub=self.progress, shutdown_self_flag=stop, recording_path=video.parent.parent,
            save_annotated_video=True, annotation_input=module.AnnotationInput.RAW, pipeline_id="job",
            pipeline_type=module.PosthocPipelineType.CALIBRATION,
            aggregation_finished=Mock(spec=Event, wait=Mock(side_effect=calibrated)))

    def frames(self, what: str) -> list[int]:
        return [frame for event, frame in self.events if event == what]

    @property
    def last_message(self):
        return self.progress.put.call_args_list[-1].args[0]


def test_every_observation_is_out_and_used_before_the_first_frame_is_drawn(monkeypatch, video) -> None:
    run = Run(monkeypatch, video=video, live=set(range(FRAMES)) - {3, 7}, calibrated_after=2)
    assert sorted(run.frames("publish")) == list(range(FRAMES))
    assert run.frames("detect") == [3, 7], "only what the live view missed is detected"
    assert run.frames("draw") == list(range(FRAMES))
    what = [event for event, _ in run.events]
    assert what[-FRAMES - 3:] == ["wait"] * 3 + ["draw"] * FRAMES, "the solver has the processor to itself"
    run.output.publish.assert_called_once_with()
    assert run.last_message.phase == module.VideoNodePhase.COMPLETE


def test_without_live_detections_each_frame_is_read_once(monkeypatch, video) -> None:
    run = Run(monkeypatch, video=video, live=None)
    assert run.events == [(event, frame) for frame in range(FRAMES) for event in ("detect", "publish", "draw")]
    run.output.publish.assert_called_once_with()


def test_a_live_frame_that_the_video_does_not_have_is_left_out(monkeypatch, video) -> None:
    run = Run(monkeypatch, video=video, live=set(range(FRAMES + 3)))
    assert sorted(run.frames("publish")) == list(range(FRAMES))


@pytest.mark.parametrize("cannot_clean_up", [False, True])
def test_a_video_that_cannot_be_drawn_does_not_cost_the_calibration(monkeypatch, video, cannot_clean_up) -> None:
    run = Run(monkeypatch, video=video, live=set(range(FRAMES)), cannot_draw=True, cannot_clean_up=cannot_clean_up)
    assert sorted(run.frames("publish")) == list(range(FRAMES))
    run.ipc.shutdown_pipeline.assert_not_called()
    assert run.last_message.phase == module.VideoNodePhase.COMPLETE
    assert "open in Blender" in run.last_message.detail
    run.output.publish.assert_not_called()


def test_without_live_detections_a_failed_drawing_fails_the_job(monkeypatch, video) -> None:
    run = Run(monkeypatch, video=video, live=None, cannot_draw=True)
    assert run.last_message.phase == module.VideoNodePhase.FAILED
    run.ipc.shutdown_pipeline.assert_called_once_with()


@pytest.mark.parametrize("cancel", [{"live": {0, 1, 2}, "stop_after": 5},
                                    {"live": set(range(FRAMES)), "calibrated_after": 100, "stop_while_calibrating": True}])
def test_cancelling_before_the_video_is_drawn_publishes_none(monkeypatch, video, cancel) -> None:
    run = Run(monkeypatch, video=video, **cancel)
    assert run.frames("detect")[-1:] in ([], [5])
    assert run.frames("draw") == []
    run.output.publish.assert_not_called()
    assert run.last_message.phase != module.VideoNodePhase.COMPLETE


@pytest.mark.parametrize("solves", [True, False])
def test_the_drawing_may_start_once_the_solver_is_done_with_the_processor(tmp_path, solves) -> None:
    finished, outputs = multiprocessing.Event(), multiprocessing.Queue()
    outputs.put(VideoNodeOutputMessage(camera_id="camera", frame_number=0, observation=observation(0)))

    def solve(**_) -> None:
        assert not finished.is_set()
        if not solves:
            raise ValueError("no board")

    metadata = VideoMetadata(file_path=tmp_path / "camera.mp4", width=64, height=48, fps=30.0, frame_count=1, fourcc="",
                             duration_seconds=0.1, end_frame=1)
    posthoc_aggregation_node.PosthocAggregationNode._run(
        aggregation_task_fn=solve, pipeline_id="job", pipeline_type=module.PosthocPipelineType.CALIBRATION,
        recording_info=RecordingInfo(recording_directory=str(tmp_path), recording_name="recording"),
        video_metadata={"camera": metadata}, ipc=Mock(spec=module.PipelineIPC, should_continue=True),
        shutdown_self_flag=Value("b", False), video_node_output_subscription=outputs,
        aggregator_progress_pub=Mock(spec=module.TopicPublicationQueue), aggregation_finished=finished)
    assert finished.is_set()
