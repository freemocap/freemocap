"""How often cameras saw the board together, counted the same way live and in the finished calibration."""

import numpy as np

from freemocap.core.tasks.calibration.live_capture.live_calibration import LiveCalibration
from freemocap.core.tasks.calibration.shared.shared_views import MIN_CORNERS, count_shared_views
from freemocap.tests.calibration.simulated_rig import BOARD, IMAGE_SIZE, simulated_recording


def test_a_frame_counts_for_a_camera_when_any_other_camera_saw_the_board_too() -> None:
    sees_board = np.array([
        [True, True, True],
        [True, True, False],
        [True, False, False],
        [False, False, False],
    ])
    per_camera, per_pair = count_shared_views(sees_board)
    assert per_camera.tolist() == [2, 2, 1]
    assert per_pair.tolist() == [[0, 2, 1], [2, 0, 1], [1, 1, 0]]


def test_no_frames_share_nothing() -> None:
    per_camera, per_pair = count_shared_views(np.zeros((0, 2), dtype=bool))
    assert per_camera.tolist() == [0, 0]
    assert per_pair.tolist() == [[0, 0], [0, 0]]


def test_the_live_counts_are_the_counts_of_the_whole_recording() -> None:
    corners_px = simulated_recording(cameras=4, waved=60).corners_px
    live = LiveCalibration(board_corners_mm=BOARD.corner_positions_board_frame, image_sizes=[IMAGE_SIZE] * 4)
    for frame in range(corners_px.shape[1]):
        live.add_frame(corners_px[:, frame])
    per_camera, per_pair = count_shared_views(np.isfinite(corners_px[..., 0]).sum(axis=2).T >= MIN_CORNERS)
    assert per_camera.sum() > 0
    assert live.shared_views.tolist() == per_camera.tolist()
    assert live.pair_views.tolist() == per_pair.tolist()
