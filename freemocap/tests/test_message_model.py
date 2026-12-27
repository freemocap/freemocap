"""The message model: dataclasses + CBOR encode round-trip."""
from __future__ import annotations

import cbor2
import pytest

from freemocap.core.streaming.message_model import (
    AppStateMessage,
    AppStateSnapshot,
    ChannelBlock,
    ChannelKind,
    CoordinateConvention,
    FrameMessage,
    LogMessage,
    LogRecord,
    MessageEnvelope,
    ModelInstance,
    encode_message,
)


def test_channel_block_packs_float32_little_endian():
    block = ChannelBlock.from_float32_rows(
        kind=ChannelKind.SEGMENT_ORIGINS,
        columns=("x", "y", "z"),
        rows=[[0.0, 0.0, 0.0], [0.0, 0.0, 100.0]],
    )
    assert block.kind == ChannelKind.SEGMENT_ORIGINS
    assert block.names is None  # index-keyed against the model's segments
    assert block.columns == ("x", "y", "z")
    assert len(block.data) == 6 * 4  # 2 rows x 3 columns x 4 bytes


def test_channel_block_carries_inline_names_for_tracker_keypoints():
    block = ChannelBlock.from_float32_rows(
        kind=ChannelKind.KEYPOINTS_3D,
        columns=("x", "y", "z", "reprojection_error"),
        rows=[[0.0, 0.0, 0.0, 0.5]],
        names=("nose",),
    )
    assert block.names == ("nose",)


def test_frame_message_round_trips_cbor():
    block = ChannelBlock.from_float32_rows(
        kind=ChannelKind.SEGMENT_ORIGINS,
        columns=("x", "y", "z"),
        rows=[[0.0, 0.0, 100.0]],
    )
    frame = FrameMessage(
        envelope=MessageEnvelope(timestamp=1.5),
        frame_number=99,
        instances=(ModelInstance(instance_id=0, model_id="standard_human", channels=(block,)),),
        image=b"\xff\xd8\xff",
    )
    decoded = cbor2.loads(encode_message(frame))
    assert decoded["kind"] == "frame"
    assert decoded["timestamp"] == 1.5
    assert decoded["frame_number"] == 99
    assert decoded["instances"][0]["instance_id"] == 0
    assert decoded["instances"][0]["channels"][0]["kind"] == "SEGMENT_ORIGINS"
    assert decoded["image"] == b"\xff\xd8\xff"


def test_coordinate_convention_defaults_to_blender_convention():
    message = CoordinateConvention()
    assert message.units.value == "mm"
    assert message.handedness.value == "right"
    assert message.up_axis.value == "+z"
    assert message.forward_axis.value == "+y"
    assert message.rotation_frame.value == "local"
    assert message.rotation_form.value == "quaternion"


@pytest.mark.parametrize("thread", [2**53 - 1, 2**53, 2**53 + 1, 2**64 - 1])
def test_log_thread_is_an_exact_cbor_integer(thread):
    record = LogRecord.from_logging_dict({"thread": thread})
    decoded = cbor2.loads(encode_message(LogMessage(record=record)))["record"]["thread"]
    assert type(decoded) is int
    assert decoded == thread


@pytest.mark.parametrize("invalid", [True, -1, 2**64])
def test_log_thread_rejects_values_outside_uint64(invalid):
    with pytest.raises(ValueError, match="unsigned 64-bit"):
        LogRecord.from_logging_dict({"thread": invalid})


def test_a_frame_says_everything_about_the_calibration_being_recorded():
    from freemocap.core.tasks.calibration.live_capture.capture_status import (
        CalibrationCaptureStatus, CameraPairViews, CapturedBoard, CapturedCamera, CapturedGroundPlane, CornerTraceImage,
    )
    camera = CapturedCamera(id="a", sees_board=True, shared_views=3, placed=False, position_estimates=b"",
                            trace=CornerTraceImage(cell_px=4, columns=2, rows=1, bits=b"\x80"))
    status = CalibrationCaptureStatus(
        board=CapturedBoard(squares_x=7, squares_y=5, square_length_mm=58.0, seen=True), cameras=(camera,),
        pairs=(CameraPairViews(camera_ids=("a", "b"), shared_views=3),),
        ground_plane=CapturedGroundPlane(still_frames=0, longest_still_frames=4, needed_frames=10, applied=False))
    wire = cbor2.loads(encode_message(FrameMessage(calibration_capture=status)))["calibration_capture"]
    assert wire == {
        "board": {"squares_x": 7, "squares_y": 5, "square_length_mm": 58.0, "seen": True},
        "cameras": [{"id": "a", "sees_board": True, "shared_views": 3, "placed": False, "position_estimates": b"",
                     "trace": {"cell_px": 4, "columns": 2, "rows": 1, "bits": b"\x80"}}],
        "pairs": [{"camera_ids": ["a", "b"], "shared_views": 3}],
        "ground_plane": {"still_frames": 0, "longest_still_frames": 4, "needed_frames": 10, "applied": False,
                         "set_by_user": False},
    }
    assert "calibration_capture" not in cbor2.loads(encode_message(FrameMessage()))


def test_the_check_of_the_loaded_calibration_travels_with_its_nudges() -> None:
    from freemocap.core.tasks.calibration.live_check.check_status import CalibrationCheck, CameraNudge
    nudge = CameraNudge(camera_id="b", right_degrees=1.5, up_degrees=-0.25, clockwise_degrees=0.0, reprojection_error_px=2.5)
    check = CalibrationCheck(reprojection_error_px=7.5, is_high=True, nudges=(nudge,))
    assert cbor2.loads(encode_message(FrameMessage(calibration_check=check)))["calibration_check"] == {
        "reprojection_error_px": 7.5, "is_high": True,
        "nudges": [{"camera_id": "b", "right_degrees": 1.5, "up_degrees": -0.25, "clockwise_degrees": 0.0,
                    "reprojection_error_px": 2.5}],
    }
    assert "calibration_check" not in cbor2.loads(encode_message(FrameMessage()))


def test_a_pipeline_that_tracks_only_the_board_says_so_and_whether_the_ground_plane_is_set() -> None:
    state = {"realtime_pipelines": [
        {"id": "a", "camera_group_id": "g", "camera_ids": ["0"], "alive": True, "board_only": True, "ground_plane_set": True},
        {"id": "b", "camera_group_id": "g", "camera_ids": ["1"], "alive": True},
    ]}
    wire = cbor2.loads(encode_message(AppStateMessage(state=AppStateSnapshot.from_state_dict(state))))
    assert [pipeline["board_only"] for pipeline in wire["state"]["realtime_pipelines"]] == [True, False]
    assert [pipeline["ground_plane_set"] for pipeline in wire["state"]["realtime_pipelines"]] == [True, False]
