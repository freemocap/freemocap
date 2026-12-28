"""The camera estimate made during a calibration recording, on cameras whose exact poses are known."""

import numpy as np
import pytest
from scipy.spatial.transform import Rotation

from freemocap.core.tasks.calibration.live_capture.live_calibration import MAX_KEPT_PER_PAIR, LiveCalibration
from freemocap.core.tasks.calibration.live_capture.pose_arrays import average_poses, invert_poses
from freemocap.core.tasks.calibration.shared.transform_math import robust_average_transforms
from freemocap.tests.calibration.simulated_rig import (
    BOARD,
    CAMERA_HEIGHT_MM,
    FOCAL_LENGTH_PX,
    IMAGE_SIZE,
    SimulatedRecording,
    simulated_recording,
)


def live_calibration(cameras: int) -> LiveCalibration:
    return LiveCalibration(board_corners_mm=BOARD.corner_positions_board_frame, image_sizes=[IMAGE_SIZE] * cameras)


def play(recording: SimulatedRecording, *, still_corners_px: np.ndarray | None = None) -> LiveCalibration:
    """Every frame in order, with each lens solved as soon as it is due."""
    live = live_calibration(len(recording.world_to_camera))
    for frame in range(recording.corners_px.shape[1]):
        live.add_frame(recording.corners_px[:, frame])
        while (job := live.next_lens_job()) is not None:
            live.use_lens(job.solve())
    live.place_cameras(still_corners_px=still_corners_px)
    return live


def positions(world_to_camera: np.ndarray) -> np.ndarray:
    return invert_poses(world_to_camera)[:, :3, 3]


def test_shared_views_count_frames_in_which_another_camera_sees_the_board_too() -> None:
    live = live_calibration(3)
    board = np.random.default_rng(0).uniform(100, 600, (BOARD.n_corners, 2))
    unseen = np.full((BOARD.n_corners, 2), np.nan)
    five_corners = np.where(np.arange(BOARD.n_corners)[:, None] < 5, board, np.nan)
    for frame in ([board, board, unseen], [board, board, board], [board, unseen, unseen], [board, five_corners, unseen]):
        live.add_frame(np.stack(frame))
    assert live.shared_views.tolist() == [2, 2, 1]
    assert live.pair_views.tolist() == [[0, 2, 1], [2, 0, 1], [1, 1, 0]]


def test_cameras_are_placed_where_they_are() -> None:
    recording = simulated_recording(cameras=4)
    live = play(recording)
    assert live.placed.all()
    # Without a ground plane the first camera is the origin, as in the finished calibration.
    np.testing.assert_allclose(live.world_to_camera[0], np.eye(4), atol=1e-9)
    truth = positions(recording.world_to_camera @ invert_poses(recording.world_to_camera[:1]))
    assert np.linalg.norm(positions(live.world_to_camera) - truth, axis=1).max() < 120  # mm, on a ring 5 m across
    for lens in live.lenses:
        assert lens.fx == pytest.approx(FOCAL_LENGTH_PX, rel=0.05)


def test_the_error_is_close_to_the_noise_of_the_corners() -> None:
    median, p90 = play(simulated_recording(cameras=4)).errors_px().T
    assert (median < 1.0).all() and (p90 < 2.0).all()
    assert (p90 > median).all()


def test_a_camera_that_shares_no_frame_with_the_others_is_left_out() -> None:
    recording = simulated_recording(cameras=4)
    seen_by_the_last = np.isfinite(recording.corners_px[3, :, 0, 0])
    recording.corners_px[:3, seen_by_the_last] = np.nan
    live = play(recording)
    assert live.placed.tolist() == [True, True, True, False]
    assert np.isnan(live.errors_px()[3]).all() and len(live.position_estimates(3)) == 0


def test_a_board_that_does_not_move_adds_nothing_to_the_estimate() -> None:
    recording = simulated_recording(cameras=3, on_the_ground=200, waved=0)
    live = play(recording)
    assert live.shared_views.max() == 200
    assert live.kept_frames < 5
    assert not live.placed.any()


def test_a_long_recording_stops_adding_frames_for_pairs_that_have_enough() -> None:
    once = simulated_recording(cameras=3, waved=1500)
    live = play(once)
    assert live.kept_frames <= 3 * MAX_KEPT_PER_PAIR
    assert live.shared_views.max() > MAX_KEPT_PER_PAIR


def test_a_board_that_lay_still_becomes_the_ground_plane() -> None:
    recording = simulated_recording(cameras=4, on_the_ground=30)
    live = play(recording, still_corners_px=np.nanmean(recording.corners_px[:, :30], axis=1))
    assert live.on_ground_plane
    np.testing.assert_allclose(positions(live.world_to_camera)[:, 2], CAMERA_HEIGHT_MM, atol=60)
    np.testing.assert_allclose(positions(live.world_to_camera), positions(recording.world_to_camera), atol=90)


def test_a_board_that_does_not_come_out_as_it_is_never_becomes_the_ground_plane() -> None:
    one = simulated_recording(cameras=1, on_the_ground=30)
    # Two cameras in one place see no depth, so the board can come out anywhere, and the cameras with it.
    recording = SimulatedRecording(corners_px=np.repeat(one.corners_px, 2, axis=0),
                                   world_to_camera=np.repeat(one.world_to_camera, 2, axis=0))
    live = play(recording, still_corners_px=np.nanmean(recording.corners_px[:, :30], axis=1))
    assert live.placed.all() and not live.on_ground_plane
    assert np.abs(positions(live.world_to_camera)).max() < 200


def test_every_kept_view_gives_one_position_estimate_near_the_camera() -> None:
    recording = simulated_recording(cameras=4)
    live = play(recording)
    estimates = live.position_estimates(0)
    assert len(estimates) > 10
    assert np.median(np.linalg.norm(estimates - positions(live.world_to_camera)[0], axis=1)) < 100


@pytest.mark.parametrize("degrees", [90, 170, 179, 180])
def test_poses_of_cameras_that_face_each_other_have_an_average_too(degrees: float) -> None:
    rng = np.random.default_rng(0)
    axis = np.array([0.1, 0.99, 0.1])
    truth = Rotation.from_rotvec(np.radians(degrees) * axis / np.linalg.norm(axis))
    for _ in range(20):
        poses = np.tile(np.eye(4), (40, 1, 1))
        poses[:, :3, :3] = (truth * Rotation.from_rotvec(rng.normal(0, np.radians(1), (40, 3)))).as_matrix()
        poses[:4, :3, :3] = Rotation.random(4, random_state=1).as_matrix()
        poses[:, :3, 3] = np.array([0, 1500, 4000]) + rng.normal(0, 10, (40, 3))
        average = average_poses(poses)
        assert np.degrees((Rotation.from_matrix(average[:3, :3]) * truth.inv()).magnitude()) < 1.5
        assert np.linalg.norm(average[:3, 3] - [0, 1500, 4000]) < 10


def test_one_row_of_corners_does_not_spoil_the_lens() -> None:
    recording = simulated_recording(cameras=3)
    clean = play(recording)
    # The board enters the image row by row. All corners in one line fit any lens, and OpenCV then keeps its first guess.
    row = np.arange(BOARD.n_corners) // (BOARD.squares_x - 1)
    seen = np.flatnonzero(np.isfinite(recording.corners_px[0]).all(axis=(1, 2)))
    for frame in seen[5::5]:
        recording.corners_px[0, frame, row != 2] = np.nan
    live = play(recording)
    assert live.shared_views.tolist() == clean.shared_views.tolist()
    assert live.lenses[0].fx == pytest.approx(FOCAL_LENGTH_PX, rel=0.05)


def test_averaging_poses_matches_the_average_of_the_final_solve() -> None:
    poses = play(simulated_recording(cameras=3)).world_to_camera[1]
    rng = np.random.default_rng(1)
    scattered = np.stack([poses.copy() for _ in range(40)])
    scattered[:, :3, 3] += rng.normal(0, 20, (40, 3))
    scattered[::9, :3, :3] = np.eye(3)
    np.testing.assert_allclose(average_poses(scattered), robust_average_transforms(list(scattered)), atol=1e-9)
