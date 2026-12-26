"""When the board counts as lying still during a recording, which is what the ground plane is taken from."""

import numpy as np

from freemocap.core.tasks.calibration.live_capture.still_board import StillBoard
from freemocap.tests.calibration.simulated_rig import BOARD, simulated_recording


def still_board() -> StillBoard:
    return StillBoard(board_corners_mm=BOARD.corner_positions_board_frame, square_length_mm=BOARD.square_length_mm)


def play(board: StillBoard, corners_px: np.ndarray, *, first_frame: int = 0, every: int = 1) -> StillBoard:
    for index in range(corners_px.shape[1]):
        board.add_frame(frame_number=first_frame + index * every, corners_px=corners_px[:, index])
    return board


def test_a_board_on_the_ground_is_still_until_it_is_picked_up() -> None:
    recording = simulated_recording(cameras=3, on_the_ground=30, waved=60)
    board = play(still_board(), recording.corners_px[:, :30])
    assert board.still_frames == board.longest_still_frames == 30
    play(board, recording.corners_px[:, 30:], first_frame=30)
    assert board.still_frames < 10
    assert board.longest_still_frames == 30
    truth = np.nanmean(recording.corners_px[:, :30], axis=1)
    np.testing.assert_allclose(board.longest_still_corners_px, truth, atol=1e-6)


def test_nine_frames_are_not_enough() -> None:
    corners = simulated_recording(cameras=3, on_the_ground=10, waved=0).corners_px
    assert play(still_board(), corners[:, :9]).longest_still_corners_px is None
    assert play(still_board(), corners).longest_still_corners_px is not None


def test_a_slowly_carried_board_is_not_still() -> None:
    corners = simulated_recording(cameras=3, on_the_ground=30, waved=0).corners_px
    per_frame = np.array([1.0, 0.0])  # px, which is about 3 mm where the board lies
    carried = corners + np.arange(30)[None, :, None, None] * per_frame
    assert play(still_board(), carried).longest_still_frames < 10


def test_one_camera_alone_does_not_make_a_ground_plane() -> None:
    corners = simulated_recording(cameras=3, on_the_ground=30, waved=0).corners_px
    corners[1:] = np.nan
    assert play(still_board(), corners).longest_still_frames == 0


def test_frames_the_live_view_skipped_count_as_still() -> None:
    corners = simulated_recording(cameras=3, on_the_ground=10, waved=0).corners_px
    assert play(still_board(), corners, every=3).still_frames == 28


def test_a_longer_still_time_replaces_a_shorter_one() -> None:
    recording = simulated_recording(cameras=3, on_the_ground=12, waved=40)
    board = play(still_board(), recording.corners_px)
    first = board.longest_still_corners_px
    later = simulated_recording(cameras=3, on_the_ground=25, waved=0, seed=5).corners_px + 40.0
    play(board, later, first_frame=52)
    assert board.longest_still_frames == 25
    assert np.nanmin(board.longest_still_corners_px - first) > 30
