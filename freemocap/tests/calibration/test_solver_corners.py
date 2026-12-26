"""Which corners the solver gets and which error it reports, on a three-camera rig whose exact answer is known."""

import cv2
import numpy as np
import pytest
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.tasks.calibration.anipose_calibration.helpers import bundle_adjust
from freemocap.core.tasks.calibration.anipose_calibration.helpers.freemocap_anipose import (
    BoardObservations,
    resample_points,
)
from freemocap.core.tasks.calibration.charuco_board.charuco_board_ops import get_object_points
from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tasks.triangulation.triangulator import Triangulator

BOARD = CharucoBoardDefinition(squares_x=7, squares_y=5, square_length_mm=58.0)


def rig(*, right_camera_tilted_deg: float = 0.0) -> list[CameraModel]:
    """Three cameras side by side, 400 mm apart, looking the same way."""
    tilts = {"left": 0.0, "middle": 0.0, "right": right_camera_tilted_deg}
    return [
        CameraModel(
            id=name, index=index, image_size=(1280, 720),
            intrinsics=CameraIntrinsics(fx=900.0, fy=900.0, cx=639.5, cy=359.5),
            extrinsics=CameraExtrinsics.from_rodrigues(
                rvec=np.array([np.radians(tilt), 0.0, 0.0]), tvec=np.array([400.0 * (1 - index), 0.0, 0.0]),
            ),
        )
        for index, (name, tilt) in enumerate(tilts.items())
    ]


def corner_pixels(cameras: list[CameraModel], frames: int = 12) -> np.ndarray:
    """(cameras, frames, corners, 2): the board tilted differently in every frame, about 1.8 m away."""
    board = get_object_points(BOARD).reshape(-1, 3)
    board = board - board.mean(axis=0)
    turns = [np.array([0.5 * np.sin(frame), 0.5 * np.cos(2 * frame), 0.3 * np.sin(3 * frame)]) for frame in range(frames)]
    world = np.stack([board @ cv2.Rodrigues(turn)[0].T + [0.0, 0.0, 1800.0 + 20 * i] for i, turn in enumerate(turns)])
    return Triangulator(cameras=cameras).project(world.reshape(-1, 3)).reshape(len(cameras), frames, -1, 2)


def solver_rows(pixels: np.ndarray) -> list[list[dict]]:
    return [
        [
            {"framenum": (0, frame), "corners": seen[np.isfinite(seen[:, 0])].reshape(-1, 1, 2),
             "ids": np.flatnonzero(np.isfinite(seen[:, 0])), "filled": seen.reshape(-1, 1, 2)}
            for frame, seen in enumerate(camera)
        ]
        for camera in pixels
    ]


def test_corners_two_cameras_share_are_drawn_as_often_as_corners_all_cameras_share() -> None:
    seen_by_all, seen_by_two = 1200, 600
    count = seen_by_all + seen_by_two
    pixels = np.zeros((3, count, 2))
    pixels[2, seen_by_all:] = np.nan
    np.random.seed(0)
    _, drawn = resample_points(pixels, BoardObservations(
        object_points=np.zeros((count, 3)), corner_ids=np.arange(count, dtype=np.int32),
        rotation_vectors=np.zeros((3, count, 3)), translation_vectors=np.zeros((3, count, 3)),
    ), num_samples=1000)
    # The first two cameras share all 1800, so a third of their 1000 should be corners the last camera missed.
    assert (drawn.corner_ids >= seen_by_all).sum() == pytest.approx(333, abs=50)


def test_a_camera_that_never_sees_the_same_corner_as_another_is_named() -> None:
    cameras = rig()
    pixels = corner_pixels(cameras)
    pixels[:2, :, 12:] = np.nan  # left and middle see the top half of the board,
    pixels[2, :, :12] = np.nan   # right sees the bottom half, always in the same frames
    with pytest.raises(ValueError, match="same corner") as raised:
        bundle_adjust.calibrate_cameras_from_rows(cameras=cameras, all_rows=solver_rows(pixels), board=BOARD)
    assert "'right'" in str(raised.value)
    assert "'left'" not in str(raised.value) and "'middle'" not in str(raised.value)


def test_a_camera_no_corner_can_be_placed_for_is_named(monkeypatch: pytest.MonkeyPatch) -> None:
    cameras = rig()
    pixels = corner_pixels(cameras)
    nothing_placed = np.array([[1.0, 2.0], [1.0, 2.0], [np.nan, np.nan]])
    monkeypatch.setattr(bundle_adjust, "corner_errors", lambda *_: nothing_placed)
    with pytest.raises(ValueError, match="end of their lens") as raised:
        bundle_adjust.calibrate_cameras_from_rows(cameras=cameras, all_rows=solver_rows(pixels), board=BOARD)
    assert "'right'" in str(raised.value) and "'left'" not in str(raised.value)


def test_one_tilted_camera_shows_in_the_error_over_all_cameras() -> None:
    pixels = corner_pixels(rig()).reshape(3, -1, 2)
    assert np.nanmedian(bundle_adjust.corner_errors(rig(), pixels)) < 1e-6
    assert np.nanmedian(bundle_adjust.corner_errors(rig(right_camera_tilted_deg=6.0), pixels)) > 5.0
