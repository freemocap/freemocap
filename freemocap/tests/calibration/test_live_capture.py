"""What the aggregation node knows and reports while a calibration is being recorded."""

import pickle
import time
from pathlib import Path

import numpy as np
import pytest
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.tasks.calibration.live_capture.capture_status import CalibrationCaptureStatus
from freemocap.core.tasks.calibration.live_capture.live_calibration import LiveCalibration
from freemocap.core.tasks.calibration.live_capture.live_capture import LiveCapture
from freemocap.tests.calibration.simulated_rig import (
    BOARD,
    CAMERA_HEIGHT_MM,
    IMAGE_SIZE,
    SimulatedRecording,
    board_observation,
    simulated_recording,
)

CAMERA_IDS = ("left", "middle", "right")


@pytest.fixture
def recording_info(tmp_path: Path) -> RecordingInfo:
    return RecordingInfo(recording_directory=str(tmp_path), recording_name="rec")


def live_capture(recording_info: RecordingInfo, *, align_to_ground_plane: bool = True) -> LiveCapture:
    return LiveCapture(
        recording_info=recording_info, board=BOARD, camera_indices={name: 2 * i for i, name in enumerate(CAMERA_IDS)},
        image_sizes={name: IMAGE_SIZE for name in CAMERA_IDS}, align_to_ground_plane=align_to_ground_plane,
    )


def play(capture: LiveCapture, recording: SimulatedRecording, *, frames: slice = slice(None)) -> list:
    estimates = []
    for frame in range(recording.corners_px.shape[1])[frames]:
        estimate = capture.update(frame_number=frame, observations={
            name: board_observation(frame_number=frame, corners_px=recording.corners_px[i, frame])
            for i, name in enumerate(CAMERA_IDS)
        })
        if estimate is not None:
            estimates.append(estimate)
        time.sleep(0.002)  # the lens thread needs time that a live view has
    return estimates


def test_counts_cameras_and_traces_are_all_in_one_status(recording_info: RecordingInfo) -> None:
    recording = simulated_recording(cameras=3)
    capture = live_capture(recording_info)
    estimates = play(capture, recording)
    status = capture.status()
    capture.close()

    sees = np.isfinite(recording.corners_px[..., 0, 0])
    shared = sees & (sees.sum(axis=0) >= 2)
    assert [camera.id for camera in status.cameras] == list(CAMERA_IDS)
    assert [camera.shared_views for camera in status.cameras] == shared.sum(axis=1).tolist()
    assert {pair.camera_ids: pair.shared_views for pair in status.pairs} == {
        ("left", "middle"): (sees[0] & sees[1]).sum(), ("left", "right"): (sees[0] & sees[2]).sum(),
        ("middle", "right"): (sees[1] & sees[2]).sum(),
    }
    assert [camera.sees_board for camera in status.cameras] == sees[:, -1].tolist()
    assert status.problem is None and status.board.seen and capture.recognized_board == BOARD
    assert (status.board.squares_x, status.board.squares_y, status.board.square_length_mm) == (7, 5, 58.0)
    for camera in status.cameras:
        assert np.unpackbits(np.frombuffer(camera.trace.bits, np.uint8)).sum() > 200
        if camera.placed:
            assert 0 < camera.median_error_px < camera.p90_error_px < 5
            assert len(camera.position_estimates) % 12 == 0

    placed = [camera.id for camera in status.cameras if camera.placed]
    assert len(placed) >= 2 and [model.id for model in estimates[-1].cameras] == placed
    assert {model.id: model.index for model in estimates[-1].cameras} == {name: 2 * CAMERA_IDS.index(name) for name in placed}
    assert estimates[0].moved_far and not all(estimate.moved_far for estimate in estimates)


def test_the_ground_plane_is_reported_before_any_camera_has_a_place(recording_info: RecordingInfo) -> None:
    recording = simulated_recording(cameras=3, on_the_ground=40)
    capture = live_capture(recording_info)
    assert not play(capture, recording, frames=slice(0, 40))
    lying = capture.status().ground_plane
    assert (lying.still_frames, lying.longest_still_frames, lying.needed_frames, lying.applied) == (40, 40, 10, False)
    cameras = play(capture, recording, frames=slice(40, None))[-1].cameras
    capture.close()
    assert capture.status().ground_plane.applied
    np.testing.assert_allclose([camera.world_position[2] for camera in cameras], CAMERA_HEIGHT_MM, atol=120)


def test_no_ground_plane_is_reported_when_none_is_wanted(recording_info: RecordingInfo) -> None:
    capture = live_capture(recording_info, align_to_ground_plane=False)
    cameras = play(capture, simulated_recording(cameras=3, on_the_ground=40))[-1].cameras
    capture.close()
    assert capture.status().ground_plane is None
    np.testing.assert_allclose(cameras[0].world_position, 0, atol=1e-6)


def test_an_estimate_that_fails_stops_nothing_else(recording_info: RecordingInfo, monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(*_: object, **__: object) -> None:
        raise ValueError("no such lens")

    monkeypatch.setattr(LiveCalibration, "next_lens_job", broken)
    recording = simulated_recording(cameras=3, waved=60)
    capture = live_capture(recording_info)
    assert play(capture, recording) == []
    status = capture.status()
    capture.close()
    assert status.problem == "no such lens"
    assert max(camera.shared_views for camera in status.cameras) > 2
    observations = pickle.loads(capture.save_detections().read_bytes())["observations"]
    assert [len(observations[name]) for name in CAMERA_IDS] == [60, 60, 60]


def test_finding_out_which_board_it_is_starts_everything_over(recording_info: RecordingInfo) -> None:
    capture = live_capture(recording_info)
    play(capture, simulated_recording(cameras=3, waved=60))
    capture.use_board(BOARD.model_copy(deep=True))
    assert max(camera.shared_views for camera in capture.status().cameras) > 2
    other = CharucoBoardDefinition.create_letter_size_5x3()
    capture.use_board(other)
    status: CalibrationCaptureStatus = capture.status()
    assert (status.board.squares_x, status.board.seen, capture.recognized_board) == (5, False, None)
    assert max(camera.shared_views for camera in status.cameras) == 0
    assert np.frombuffer(status.cameras[0].trace.bits, np.uint8).max() == 0
    # A camera that has not switched yet still reports the old board.
    play(capture, simulated_recording(cameras=3, waved=20))
    capture.close()
    assert max(camera.shared_views for camera in capture.status().cameras) == 0
    assert set(map(len, pickle.loads(capture.save_detections().read_bytes())["observations"].values())) == {0}


def test_a_camera_without_a_result_this_frame_is_not_counted_as_seeing_the_board(recording_info: RecordingInfo) -> None:
    corners = simulated_recording(cameras=3, on_the_ground=1, waved=0).corners_px[:, 0]
    capture = live_capture(recording_info)
    capture.update(frame_number=0, observations={
        "left": board_observation(frame_number=0, corners_px=corners[0]),
        "middle": board_observation(frame_number=0, corners_px=corners[1]), "right": None,
    })
    capture.close()
    assert [camera.sees_board for camera in capture.status().cameras] == [True, True, False]
