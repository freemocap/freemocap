"""Regenerate the message-model golden fixtures (CBOR bytes).

Run from project/freemocap::

    uv run python -m freemocap.tests.streaming_fixtures.regenerate_message_golden

These fixtures are the cross-language parity anchors: the TS fixtures under
``freemocap-ui/src/services/server/transport/__fixtures__/`` must be BYTE-IDENTICAL
copies of these files (the Python guard test ``test_golden_fixtures.py`` pins the
Python side; copy the regenerated .bin files into the UI directory after any
intentional change).

Re-running REWRITES the fixtures, and therefore IS a contract change.
"""
from __future__ import annotations

from pathlib import Path

import cbor2
import numpy as np

from freemocap.core.streaming.message_model import (
    STANDARD_HUMAN_MODEL_ID,
    AppStateMessage,
    AppStateSnapshot,
    CalibratedCamera,
    CameraCalibrationMatch,
    CameraExtrinsicsMessage,
    CameraIntrinsicsMessage,
    CameraRotation,
    CaptureSnapshot,
    ChannelBlock,
    ChannelKind,
    CoordinateConvention,
    FrameMessage,
    MessageEnvelope,
    ModelDefinition,
    ModelInstance,
    RealtimePipelineSnapshot,
    encode_message,
)
from freemocap.core.streaming.rest_geometry import (
    ModelConnectionGroup,
    ModelLandmarkGroup,
    PrimaryAxis,
    RestLandmark,
    RestSegment,
)
from freemocap.core.tasks.calibration.live_capture.capture_status import (
    CalibrationCaptureStatus,
    CameraPairViews,
    CapturedBoard,
    CapturedCamera,
    CapturedGroundPlane,
    CornerTraceImage,
)
from freemocap.core.tasks.calibration.live_check.check_status import CalibrationCheck, CameraNudge

FIXTURE_DIR = Path(__file__).parent


def build_convention_message() -> bytes:
    return cbor2.dumps(CoordinateConvention().to_cbor_message())


def build_model_message() -> bytes:
    # A synthetic 2-segment model; the spine orientation is a non-exact unit
    # quaternion (90 deg about z) — it pins "no float16 downcast" on scalar
    # floats in the TS parity test. The model is dimensionless: lengths and rest
    # positions are fractions of body height, as the standard human's are.
    model = ModelDefinition(
        model_id=STANDARD_HUMAN_MODEL_ID,
        segments=(
            RestSegment(
                name="hips",
                parent=None,
                primary_axis=PrimaryAxis(value="y"),
                rest_orientation=(1.0, 0.0, 0.0, 0.0),
                length_proportion=0.1,
            ),
            RestSegment(
                name="spine",
                parent="hips",
                primary_axis=PrimaryAxis(value="y"),
                rest_orientation=(0.7071067811865476, 0.0, 0.0, 0.7071067811865476),
                length_proportion=0.2,
            ),
        ),
        landmarks=(
            RestLandmark(name="hips_center", rest_position=(0.0, 0.0, 0.0)),
            RestLandmark(name="neck_center", rest_position=(0.0, 0.0, 0.2)),
        ),
        connections=(("hips", "spine"),),
        # Landmark-level structure with its colour already resolved — the only kind of
        # structure a one-segment model (a charuco board) can offer.
        landmark_groups=(
            ModelLandmarkGroup(
                name="trunk_points",
                landmark_names=("hips_center", "neck_center"),
                color="#4488ff",
            ),
        ),
        landmark_connections=(
            ModelConnectionGroup(
                name="trunk_outline",
                pairs=(("hips_center", "neck_center"),),
                color="#14ff14",
            ),
        ),
        scale_reference_name="body_height",
    )
    return cbor2.dumps(model.to_cbor_message())


def build_frame_message() -> bytes:
    segment_origins = ChannelBlock.from_float32_rows(
        kind=ChannelKind.SEGMENT_ORIGINS,
        columns=("x", "y", "z"),
        rows=[[0.0, 0.0, 0.0], [0.0, 0.0, 100.0]],
    )
    rotations_world = ChannelBlock.from_float32_rows(
        kind=ChannelKind.ROTATIONS_WORLD,
        columns=("w", "x", "y", "z"),
        rows=[[1.0, 0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0]],
    )
    # The frame's `cameras` array describes EVERY live camera. Pin both shapes: one
    # the calibration covers, and one it does not (null intrinsics/extrinsics, which a
    # consumer must handle without dereferencing them).
    calibrated_camera = CalibratedCamera(
        id="cam-golden-0",
        index=0,
        rotation=CameraRotation.NONE,
        image_size=(1280, 720),
        intrinsics=CameraIntrinsicsMessage(
            fx=900.0, fy=900.0, cx=640.0, cy=360.0, k1=0.0, k2=0.0, p1=0.0, p2=0.0
        ),
        extrinsics=CameraExtrinsicsMessage(
            quaternion_wxyz=(1.0, 0.0, 0.0, 0.0),
            translation=(0.0, 0.0, 0.0),
        ),
        match_kind=CameraCalibrationMatch.EXACT,
        calibration_camera_id="cam-golden-0",
    )
    uncalibrated_camera = CalibratedCamera.unmatched(
        camera_id="cam-golden-1",
        camera_index=1,
        rotation=CameraRotation.CLOCKWISE_90,
        image_size=(720, 1280),
    )
    frame = FrameMessage(
        envelope=MessageEnvelope(timestamp=1.5),
        frame_number=99,
        cameras=(calibrated_camera, uncalibrated_camera),
        instances=(
            ModelInstance(
                instance_id=0,
                model_id=STANDARD_HUMAN_MODEL_ID,
                channels=(segment_origins, rotations_world),
                # The instance is where a size lives: the model above is dimensionless.
                # 1700 mm of `body_height`, the unit that model names.
                fitted_scale_mm=1700.0,
            ),
        ),
        image=b"\xff\xd8\xffgolden-fake-jpeg",
    )
    return encode_message(frame)


def build_calibration_frame_message() -> bytes:
    """A frame of a calibration recording in which one camera has a place already and the other has none yet."""
    placed = CalibratedCamera(
        id="cam-golden-0", index=0, rotation=CameraRotation.NONE, image_size=(1280, 720),
        intrinsics=CameraIntrinsicsMessage(
            fx=900.0, fy=900.0, cx=640.0, cy=360.0, k1=-0.05, k2=0.0, p1=0.0, p2=0.0,
        ),
        extrinsics=CameraExtrinsicsMessage(quaternion_wxyz=(1.0, 0.0, 0.0, 0.0), translation=(0.0, 0.0, 0.0)),
        match_kind=CameraCalibrationMatch.ESTIMATED, calibration_camera_id="cam-golden-0",
    )
    waiting = CalibratedCamera.unmatched(
        camera_id="cam-golden-1", camera_index=1, rotation=CameraRotation.NONE, image_size=(1280, 720),
    )
    seen = np.zeros((3, 5), dtype=bool)
    seen[0, 0] = seen[1, 3] = seen[2, 4] = True
    capture = CalibrationCaptureStatus(
        board=CapturedBoard(squares_x=7, squares_y=5, square_length_mm=58.0, seen=True),
        cameras=(
            CapturedCamera(
                id="cam-golden-0", sees_board=True, shared_views=12, placed=True,
                trace=CornerTraceImage(cell_px=4, columns=5, rows=3, bits=np.packbits(seen).tobytes()),
                position_estimates=np.array([[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]], dtype="<f4").tobytes(),
                median_error_px=0.5, p90_error_px=1.5,
            ),
            CapturedCamera(
                id="cam-golden-1", sees_board=False, shared_views=12, placed=False,
                trace=CornerTraceImage(cell_px=4, columns=5, rows=3, bits=b"\x00\x00"), position_estimates=b"",
            ),
        ),
        pairs=(CameraPairViews(camera_ids=("cam-golden-0", "cam-golden-1"), shared_views=12),),
        ground_plane=CapturedGroundPlane(still_frames=4, longest_still_frames=11, needed_frames=10, applied=True, set_by_user=True),
    )
    return encode_message(FrameMessage(
        envelope=MessageEnvelope(timestamp=2.5), frame_number=100, cameras=(placed, waiting),
        calibration_capture=capture,
    ))


def build_checked_frame_message() -> bytes:
    """A frame of live tracking with a calibration that no longer fits, because one camera was bumped."""
    return encode_message(FrameMessage(
        envelope=MessageEnvelope(timestamp=3.5), frame_number=101,
        calibration_check=CalibrationCheck(
            reprojection_error_px=7.5, is_high=True,
            nudges=(CameraNudge(camera_id="cam-golden-1", right_degrees=1.25, up_degrees=-0.5, clockwise_degrees=0.0,
                                reprojection_error_px=2.5),),
        ),
    ))


def build_calibration_state_message() -> bytes:
    return encode_message(AppStateMessage(
        envelope=MessageEnvelope(timestamp=2.5), server_pid=4242,
        state=AppStateSnapshot(
            realtime_pipelines=(RealtimePipelineSnapshot(
                id="live", camera_group_id="group", camera_ids=("cam-golden-0", "cam-golden-1"), alive=True, board_only=True,
                ground_plane_set=True,
            ),),
            capture=CaptureSnapshot(
                kind="calibration", recording_name="golden_calibration", recording_path="/recordings/golden_calibration",
                started_at=1766700000.25,
            ),
        ),
    ))


MESSAGES = {
    "message_convention_golden.bin": build_convention_message,
    "message_model_golden.bin": build_model_message,
    "message_frame_golden.bin": build_frame_message,
    "message_calibration_frame_golden.bin": build_calibration_frame_message,
    "message_calibration_state_golden.bin": build_calibration_state_message,
    "message_calibration_check_golden.bin": build_checked_frame_message,
}


def main() -> None:
    for filename, builder in MESSAGES.items():
        data = builder()
        path = FIXTURE_DIR / filename
        path.write_bytes(data)
        print("wrote %s (%d bytes)" % (path, len(data)))


if __name__ == "__main__":
    main()
