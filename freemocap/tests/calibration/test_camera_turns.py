"""Which camera was turned, and which way back lowers the reprojection error most, with every answer known exactly."""

import cv2
import numpy as np
import pytest

from freemocap.core.tasks.calibration.live_check.camera_turns import SharedPoints
from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tasks.triangulation.triangulator import Triangulator
from freemocap.tests.calibration.simulated_rig import FOCAL_LENGTH_PX, IMAGE_SIZE, K1, camera_ring

NOISE_PX = 2.0


def cameras_around(count: int) -> list[CameraModel]:
    return [
        CameraModel(
            id=f"camera {index}", index=index, image_size=IMAGE_SIZE,
            intrinsics=CameraIntrinsics(fx=FOCAL_LENGTH_PX, fy=FOCAL_LENGTH_PX, cx=639.5, cy=359.5, k1=K1),
            extrinsics=CameraExtrinsics.from_rodrigues(rvec=cv2.Rodrigues(pose[:3, :3])[0].ravel(), tvec=pose[:3, 3]),
        )
        for index, pose in enumerate(camera_ring(count))
    ]


def turned(camera: CameraModel, *, right: float = 0.0, up: float = 0.0, clockwise: float = 0.0) -> CameraModel:
    """The camera after someone standing behind it has turned it by these degrees, on the spot."""
    own_axes_to_world = camera.extrinsics.rotation_matrix.T
    for degrees, axis in ((right, (0, 1, 0)), (up, (1, 0, 0)), (clockwise, (0, 0, 1))):
        own_axes_to_world = own_axes_to_world @ cv2.Rodrigues(np.deg2rad(degrees) * np.array(axis, float))[0]
    rotation = own_axes_to_world.T
    return camera.model_copy(update={"extrinsics": CameraExtrinsics.from_rodrigues(
        rvec=cv2.Rodrigues(rotation)[0].ravel(), tvec=-rotation @ camera.extrinsics.world_position)})


def seen_by(cameras: list[CameraModel], *, frames: int = 15, points: int = 20, noise_px: float = NOISE_PX) -> np.ndarray:
    """(cameras, frames, points, 2): someone walking about between the cameras."""
    rng = np.random.default_rng(3)
    body = rng.uniform([-300, -300, 100], [300, 300, 1700], (points, 3))
    walk = np.stack([300 * np.sin(np.arange(frames) / 5), 200 * np.cos(np.arange(frames) / 7), np.zeros(frames)], axis=-1)
    pixels = Triangulator(cameras=cameras).project((body[None] + walk[:, None]).reshape(-1, 3))
    return np.asarray(pixels).reshape(len(cameras), frames, points, 2) + rng.normal(0, noise_px, (len(cameras), frames, points, 2))


def test_the_helper_turns_a_camera_the_way_its_words_say() -> None:
    camera = cameras_around(3)[0]
    look, right_side, down = camera.extrinsics.rotation_matrix[2], camera.extrinsics.rotation_matrix[0], camera.extrinsics.rotation_matrix[1]
    assert turned(camera, right=2).extrinsics.rotation_matrix[2] @ right_side > 0.03
    assert turned(camera, up=2).extrinsics.rotation_matrix[2] @ down < -0.03
    assert turned(camera, clockwise=2).extrinsics.rotation_matrix[0] @ down > 0.03
    assert turned(camera, clockwise=2).extrinsics.rotation_matrix[2] @ look == pytest.approx(1)


def test_a_calibration_that_fits_has_only_the_noise_as_error() -> None:
    cameras = cameras_around(3)
    points = SharedPoints(cameras=cameras, pixels=seen_by(cameras))
    # Two of three coordinates per camera are left over after a point has been fitted, so less than the noise itself.
    assert 0.5 * NOISE_PX < points.error_px() < 1.2 * NOISE_PX
    for camera in range(3):
        turn = points.best_turn(camera)
        assert np.linalg.norm(turn.degrees) < 0.3
        assert turn.error_px == pytest.approx(points.error_px(), rel=0.1)


@pytest.mark.parametrize("bumped", [0, 1, 2])
@pytest.mark.parametrize(("bump", "way_back"), [
    ({"right": 1.5}, (0.0, -1.5, 0.0)), ({"up": 1.5}, (-1.5, 0.0, 0.0)), ({"clockwise": 3.0}, (0.0, 0.0, -3.0)),
    ({"right": -4.0}, (0.0, 4.0, 0.0)),
])
def test_the_turn_that_brings_a_bumped_camera_back_is_found(
    bumped: int, bump: dict[str, float], way_back: tuple[float, float, float],
) -> None:
    calibrated = cameras_around(3)
    now = [turned(camera, **bump) if index == bumped else camera for index, camera in enumerate(calibrated)]
    points = SharedPoints(cameras=calibrated, pixels=seen_by(now))
    turns = [points.best_turn(camera) for camera in range(3)]
    assert min(turns, key=lambda turn: turn.error_px).camera == bumped
    np.testing.assert_allclose(turns[bumped].degrees, way_back, atol=0.3)
    assert turns[bumped].error_px < 0.8 * points.error_px()


def test_points_that_a_camera_does_not_see_and_wild_detections_do_not_matter() -> None:
    calibrated = cameras_around(4)
    now = [turned(camera, right=2) if index == 1 else camera for index, camera in enumerate(calibrated)]
    pixels = seen_by(now)
    pixels[0, :, :8] = np.nan
    pixels[3, 5:] = np.nan
    pixels[1:3, 7, 3] = np.nan  # no camera left to compare with
    pixels[2, ::4, 10] += 200
    points = SharedPoints(cameras=calibrated, pixels=pixels)
    np.testing.assert_allclose(points.best_turn(1).degrees, (0.0, -2.0, 0.0), atol=0.3)


def test_nothing_seen_together_is_no_error() -> None:
    cameras = cameras_around(3)
    pixels = seen_by(cameras)
    pixels[1:] = np.nan
    with pytest.raises(ValueError, match="No point is seen by two cameras"):
        SharedPoints(cameras=cameras, pixels=pixels)
