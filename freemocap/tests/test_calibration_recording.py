"""A calibration recording from its first video frame to the job that calibrates it, whoever stops it."""

import asyncio
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import cbor2
import pytest
from skellycam.core.camera_group.camera_errors import CameraStateConflict
from skellycam.core.camera_group.rust_camera_group import RustCameraGroup
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.app.calibration_recording import CalibrationRecording
from freemocap.app.freemocap_application import FreemocapApplication, RealtimeStartupConfigurationError
from freemocap.core.pipeline.posthoc.posthoc_pipeline_manager import PosthocPipelineManager
from freemocap.core.pipeline.realtime.realtime_pipeline import RealtimePipeline
from freemocap.core.pipeline.realtime.realtime_pipeline_config import RealtimePipelineConfig
from freemocap.core.streaming.message_model import AppStateMessage, encode_message
from freemocap.core.tasks.calibration.calibration_task_config import PosthocCalibrationPipelineConfig
from freemocap.core.tasks.calibration.shared.board_on_ground import BoardOnGround
from freemocap.core.tracking.board_selection import CharucoBoardMode

AUTO = PosthocCalibrationPipelineConfig(
    charuco_board=CharucoBoardDefinition(squares_x=5, squares_y=3, square_length_mm=61.5))
FOUND = CharucoBoardDefinition(squares_x=7, squares_y=5, square_length_mm=58.0)


class FakeServer:
    """The parts of the application a calibration recording uses, writing down the order they are used in."""

    def __init__(self, recording_info: RecordingInfo) -> None:
        self.calls: list[str] = []
        self.recording = False
        # Rust cameras tell less about themselves than Python ones.
        self.group = Mock(spec=RustCameraGroup)
        self.group.to_state.side_effect = lambda: SimpleNamespace(recording_in_progress=self.recording)
        self.camera_group_manager = SimpleNamespace(camera_groups={"group": self.group})
        self.live = Mock(spec=RealtimePipeline, alive=True, id="live", board_on_ground=None)
        self.live.begin_calibration_capture.side_effect = lambda **_: self.calls.append("board only")
        self.live.finish_calibration_capture = AsyncMock(side_effect=self._finish)
        self.realtime_pipeline_manager = SimpleNamespace(pipelines={"live": self.live, "dead": Mock(spec=RealtimePipeline, alive=False)})
        self.start_recording_all = AsyncMock(side_effect=self._start)
        self.stop_recording_all = AsyncMock(side_effect=self._stop)
        self.create_posthoc_calibration_pipeline = AsyncMock(side_effect=self._job)
        self.posthoc_pipeline_manager = Mock(spec=PosthocPipelineManager)
        self.should_continue = True
        self.recording_info = recording_info
        self.calibration_recording = CalibrationRecording(self)
        self.state_while_starting_the_job = None

    def reported_failure(self) -> tuple[RecordingInfo, str]:
        report = self.posthoc_pipeline_manager.report_failed_calibration
        report.assert_called_once()
        return report.call_args.kwargs["recording_info"], str(report.call_args.kwargs["error"])

    async def _start(self, **_: object) -> None:
        self.calls.append("record")
        self.recording = True

    async def _stop(self) -> RecordingInfo:
        if not self.recording:
            raise CameraStateConflict("No recording is running")
        self.calls.append("stop")
        self.recording = False
        return self.recording_info

    async def _finish(self, *, keep_detections: bool, **_: object) -> CharucoBoardDefinition | None:
        self.calls.append("save detections" if keep_detections else "drop detections")
        return FOUND

    async def _job(self, **_: object) -> SimpleNamespace:
        self.calls.append("calibrate")
        self.state_while_starting_the_job = self.calibration_recording.state()
        return SimpleNamespace(id="job")


@pytest.fixture
def server(tmp_path: Path) -> FakeServer:
    return FakeServer(RecordingInfo(recording_directory=str(tmp_path), recording_name="calibration"))


async def test_the_live_view_joins_before_the_first_frame_is_recorded(server: FakeServer) -> None:
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    assert server.calls == ["board only", "record"]
    server.live.begin_calibration_capture.assert_called_once_with(recording_info=server.recording_info, config=AUTO)
    server.realtime_pipeline_manager.pipelines["dead"].begin_calibration_capture.assert_not_called()
    state = server.calibration_recording.state()
    assert state["kind"] == "calibration" and state["recording_name"] == "calibration"
    assert Path(state["recording_path"]) == Path(server.recording_info.recording_directory) / "calibration"
    message = AppStateMessage.from_state_dict(server_pid=1, state={"camera_groups": {}, "capture": state})
    assert message.envelope.timestamp == pytest.approx(time.time(), abs=5), "a client needs our clock to count the time"
    assert cbor2.loads(encode_message(message))["state"]["capture"] == state


async def test_nothing_is_said_about_a_capture_when_there_is_none(server: FakeServer) -> None:
    assert server.calibration_recording.state() is None
    message = AppStateMessage.from_state_dict(server_pid=1, state={"camera_groups": {}, "capture": None})
    assert "capture" not in cbor2.loads(encode_message(message))["state"]


async def test_stopping_calibrates_with_the_board_that_was_seen(server: FakeServer) -> None:
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    stopped = await server.calibration_recording.stop(config=AUTO)
    assert server.calls[2:] == ["stop", "save detections", "calibrate"]
    assert (stopped.recording_info, stopped.job_id) == (server.recording_info, "job")
    used = server.create_posthoc_calibration_pipeline.await_args.kwargs["calibration_config"]
    assert used.board_mode == "explicit"
    assert (used.charuco_board.squares_x, used.charuco_board.square_length_mm) == (7, 61.5)
    # No moment in between where the client would believe nothing is going on.
    assert server.state_while_starting_the_job is not None
    assert server.calibration_recording.state() is None


async def test_a_ground_plane_that_was_set_is_there_for_the_job_even_when_the_recording_shall_not_give_one(server: FakeServer) -> None:
    server.live.board_on_ground = BoardOnGround(squares_x=7, squares_y=5, corners_px={"a": ((1.0, 2.0),), "b": (None,)})
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    assert AUTO.alignment_method is None
    await server.calibration_recording.stop(config=AUTO)
    assert BoardOnGround.load(recording_info=server.recording_info) == server.live.board_on_ground
    assert server.create_posthoc_calibration_pipeline.await_args.kwargs["calibration_config"].use_groundplane


async def test_a_board_that_was_chosen_is_not_replaced(server: FakeServer) -> None:
    chosen = AUTO.model_copy(update={"board_mode": CharucoBoardMode.EXPLICIT})
    await server.calibration_recording.start(recording_info=server.recording_info, config=chosen)
    await server.calibration_recording.stop(config=chosen)
    assert server.create_posthoc_calibration_pipeline.await_args.kwargs["calibration_config"] == chosen


async def test_a_live_view_that_starts_during_the_recording_joins_in_once(server: FakeServer) -> None:
    server.calibration_recording.poll_s = 0.01
    server.live.alive = False
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    await asyncio.sleep(0.05)
    assert server.calls == ["record"]
    server.live.alive = True
    await asyncio.sleep(0.1)
    assert server.calls == ["record", "board only"]
    server.live.begin_calibration_capture.assert_called_once_with(recording_info=server.recording_info, config=AUTO)
    await server.calibration_recording.stop(config=AUTO)
    assert server.calls[2:] == ["stop", "save detections", "calibrate"]


async def test_a_live_view_that_cannot_follow_is_asked_once(server: FakeServer) -> None:
    server.calibration_recording.poll_s = 0.01
    server.live.begin_calibration_capture.side_effect = ValueError("busy")
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    await asyncio.sleep(0.1)
    server.live.begin_calibration_capture.assert_called_once()


async def test_a_recording_that_cannot_start_leaves_the_live_view_as_it_was(server: FakeServer) -> None:
    server.start_recording_all.side_effect = CameraStateConflict("No open cameras to record")
    with pytest.raises(CameraStateConflict):
        await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    assert server.calls == ["board only", "drop detections"]
    assert server.calibration_recording.state() is None


async def test_a_second_start_does_not_touch_the_running_recording(server: FakeServer) -> None:
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    with pytest.raises(CameraStateConflict, match="already"):
        await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    server.live.begin_calibration_capture.assert_called_once()
    server.live.finish_calibration_capture.assert_not_awaited()
    assert server.calibration_recording.state() is not None


async def test_a_live_view_in_trouble_does_not_cost_the_recording(server: FakeServer) -> None:
    server.live.begin_calibration_capture.side_effect = ValueError("busy")
    server.live.finish_calibration_capture.side_effect = RuntimeError("no inference worker")
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    await server.calibration_recording.stop(config=AUTO)
    assert server.calls == ["record", "stop", "calibrate"]
    assert server.create_posthoc_calibration_pipeline.await_args.kwargs["calibration_config"] == AUTO


@pytest.mark.parametrize("who", ["another route", "closed cameras"])
async def test_a_recording_that_is_stopped_elsewhere_is_calibrated_too(server: FakeServer, who: str) -> None:
    server.calibration_recording.poll_s = 0.01
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    await asyncio.sleep(0.05)
    assert server.calls == ["board only", "record"]
    server.recording = False
    if who == "closed cameras":
        server.camera_group_manager.camera_groups.clear()
        server.stop_recording_all.side_effect = None
        server.stop_recording_all.return_value = None  # what SkellyCam says without any cameras
    await asyncio.wait_for(server.calibration_recording.watching, 2)
    assert server.calls[2:] == ["save detections", "calibrate"]
    assert server.calibration_recording.state() is None


async def test_a_recording_that_was_stopped_here_is_not_stopped_again(server: FakeServer) -> None:
    server.calibration_recording.poll_s = 0.01
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    await asyncio.sleep(0.05)
    watching = server.calibration_recording.watching
    await server.calibration_recording.stop(config=AUTO)
    await asyncio.wait_for(watching, 2)
    server.stop_recording_all.assert_awaited_once()


async def test_pressing_stop_after_it_was_stopped_elsewhere_still_calibrates(server: FakeServer) -> None:
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    server.recording = False
    stopped = await server.calibration_recording.stop(config=AUTO)
    assert stopped.recording_info == server.recording_info and server.calls[-1] == "calibrate"
    with pytest.raises(CameraStateConflict):
        await server.calibration_recording.stop(config=AUTO)


async def test_a_job_that_cannot_start_does_not_leave_the_recording_open(server: FakeServer) -> None:
    server.create_posthoc_calibration_pipeline.side_effect = RuntimeError("disk full")
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    with pytest.raises(RuntimeError, match="disk full"):
        await server.calibration_recording.stop(config=AUTO)
    assert server.calibration_recording.state() is None
    assert server.reported_failure() == (server.recording_info, "disk full")


async def test_videos_that_cannot_be_finished_do_not_leave_the_recording_open(server: FakeServer) -> None:
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)

    async def fail_after_the_cameras_let_go() -> None:
        server.recording = False
        raise RuntimeError("cannot write the timestamps")

    server.stop_recording_all.side_effect = fail_after_the_cameras_let_go
    with pytest.raises(RuntimeError, match="timestamps"):
        await server.calibration_recording.stop(config=AUTO)
    assert server.calibration_recording.state() is None, "nothing is being recorded that a second stop could end"
    server.live.finish_calibration_capture.assert_awaited_once()
    assert server.reported_failure() == (server.recording_info, "cannot write the timestamps")


async def test_a_camera_that_drops_out_leaves_every_client_with_the_reason(server: FakeServer) -> None:
    server.calibration_recording.poll_s = 0.01
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    await asyncio.sleep(0.05)
    server.recording = False
    server.stop_recording_all.side_effect = RuntimeError("Cannot change camera state: camera group has stopped")
    await asyncio.wait_for(server.calibration_recording.watching, 2)
    assert server.calibration_recording.state() is None
    assert server.reported_failure() == (server.recording_info, "Cannot change camera state: camera group has stopped")


async def test_a_stop_that_fails_can_be_pressed_again(server: FakeServer) -> None:
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    working = server.stop_recording_all.side_effect
    server.stop_recording_all.side_effect = RuntimeError("camera process busy")
    with pytest.raises(RuntimeError, match="busy"):
        await server.calibration_recording.stop(config=AUTO)
    assert server.calibration_recording.state() is not None
    server.posthoc_pipeline_manager.report_failed_calibration.assert_not_called()
    server.stop_recording_all.side_effect = working
    assert await server.calibration_recording.stop(config=AUTO) is not None


async def test_processing_settings_cannot_change_during_the_recording(server: FakeServer) -> None:
    app = object.__new__(FreemocapApplication)
    app.calibration_recording = server.calibration_recording
    app._realtime_stop_task = None
    await server.calibration_recording.start(recording_info=server.recording_info, config=AUTO)
    with pytest.raises(RealtimeStartupConfigurationError, match="calibration"):
        await app.create_or_update_realtime_pipeline(camera_configs={}, pipeline_config=RealtimePipelineConfig())
