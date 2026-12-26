"""Pixels near the image edge look along the direction the lens model says, or along none at all."""

import cv2
import numpy as np
import pytest

from freemocap.core.tasks.calibration.anipose_calibration.helpers import bundle_adjust
from freemocap.core.tasks.calibration.anipose_calibration.helpers.bundle_adjust import corner_errors
from freemocap.core.tasks.calibration.anipose_calibration.helpers.freemocap_anipose import BoardObservations
from freemocap.core.tasks.calibration.camera_matching.matching_fitness import evaluate_geometry_fitness
from freemocap.core.tasks.calibration.camera_matching.matching_models import (
    CameraMatchingConfig,
    GeometryFitnessRequest,
    GeometryFitnessStatus,
)
from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tasks.triangulation.helpers.triangulation_config import TriangulationConfig
from freemocap.core.tasks.triangulation.triangulator import Triangulator

# The lens of the reference recordings. r (1 - 0.29 r^2) stops growing at r = 1.072, 625.4 px from the centre.
WIDE = {"fx": 875.0, "fy": 875.0, "cx": 640.0, "cy": 360.0, "k1": -0.29}
PLAIN_DLT = TriangulationConfig(use_outlier_rejection=False)


def seen_through(lens: CameraIntrinsics, directions: np.ndarray) -> np.ndarray:
    """Pixels from OpenCV's forward model, which has no iterations to run out of."""
    points = np.column_stack([directions, np.ones(len(directions))]).reshape(-1, 1, 3)
    return cv2.projectPoints(points, np.zeros(3), np.zeros(3), lens.to_camera_matrix(), lens.to_dist_coeffs())[0].reshape(-1, 2)


def rig() -> list[CameraModel]:
    """Three wide cameras side by side, 500 mm apart, looking the same way."""
    return [
        CameraModel(
            id=name, index=index, image_size=(1280, 720), intrinsics=CameraIntrinsics(**WIDE),
            extrinsics=CameraExtrinsics.from_rodrigues(rvec=np.zeros(3), tvec=np.array([500.0 * (1 - index), 0.0, 0.0])),
        )
        for index, name in enumerate(("left", "middle", "right"))
    ]


@pytest.mark.parametrize(("extra", "farthest"), [
    ({}, 1.071), ({"k2": 0.12}, 1.4), ({"k1": 0.3}, 1.4), ({"k1": 0.0}, 1.4), ({"k2": 0.12, "p1": 0.002, "p2": -0.003}, 1.4),
    ({"k2": -0.05}, 0.9),
], ids=["one term", "two terms", "outward", "none", "tangential", "two inward terms"])
def test_every_pixel_the_lens_can_make_gets_its_exact_direction(extra: dict[str, float], farthest: float) -> None:
    lens = CameraIntrinsics(**{**WIDE, **extra})
    distance, around = np.meshgrid(np.linspace(0.0, farthest, 60), np.linspace(0.0, 6.0, 25))
    directions = np.column_stack([(distance * np.cos(around)).ravel(), (distance * np.sin(around)).ravel()])
    np.testing.assert_allclose(lens.directions(seen_through(lens, directions)), directions, atol=1e-9)


def test_a_pixel_past_the_reach_of_the_lens_has_no_direction() -> None:
    pixels = np.array([[640.0 + 625.0, 360.0], [640.0 + 626.0, 360.0], [1279.0, 719.0], [np.nan, np.nan]])
    directions = CameraIntrinsics(**WIDE).directions(pixels)
    assert np.isfinite(directions[0]).all()
    assert np.isnan(directions[1:]).all()


def test_a_lens_that_folds_and_grows_again_ends_at_the_fold() -> None:
    # r (1 - 0.6 r^2 + 0.15 r^4) turns back at r = 0.935, 483 px out, and reaches 500 px again only at r = 1.43.
    lens = CameraIntrinsics(**{**WIDE, "k1": -0.6, "k2": 0.15})
    directions = lens.directions(np.array([[640.0 + 480.0, 360.0], [640.0 + 500.0, 360.0]]))
    assert 0.0 < directions[0, 0] < 0.935
    assert np.isnan(directions[1]).all()


def test_a_point_near_the_image_edge_is_placed_exactly() -> None:
    cameras = rig()
    # 41 to 46 degrees off the axis of the left camera, 594 to 624 px from its image centre.
    points = np.array([[1500.0 * np.tan(np.radians(angle)) - 500.0, 20.0, 1500.0] for angle in (41.0, 43.0, 45.0, 46.0)])
    placed = Triangulator(cameras=cameras).triangulate(data2d=Triangulator(cameras=cameras).project(points), config=PLAIN_DLT)
    np.testing.assert_allclose(placed.points_3d, points, atol=1e-6)


@pytest.mark.parametrize("config", [PLAIN_DLT, TriangulationConfig()], ids=["all cameras", "outlier rejection"])
def test_a_pixel_past_the_reach_counts_as_not_seen(config: TriangulationConfig) -> None:
    cameras = rig()
    point = np.array([[100.0, 50.0, 2000.0]])
    pixels = Triangulator(cameras=cameras).project(point)
    pixels[0, 0] = 4.0, 4.0  # 729 px from the centre of the left image
    placed = Triangulator(cameras=cameras).triangulate(data2d=pixels, config=config)
    np.testing.assert_allclose(placed.points_3d, point, atol=1e-6)
    assert np.isnan(placed.reprojection_error[0, 0]) and (placed.reprojection_error[1:, 0] < 1e-6).all()
    assert placed.diagnostics is not None
    assert placed.diagnostics.observed[:, 0].tolist() == [False, True, True]
    assert pixels[0, 0].tolist() == [4.0, 4.0]


def test_pixels_past_the_reach_do_not_speak_against_a_camera_match() -> None:
    cameras = tuple(rig())
    points = np.random.default_rng(3).uniform([-600.0, -300.0, 2500.0], [600.0, 300.0, 3500.0], (12, 10, 3))
    pixels = Triangulator(cameras=list(cameras)).project(points.reshape(-1, 3)).reshape(3, 12, 10, 2)
    pixels[0, :, :3] = 4.0, 4.0
    result = evaluate_geometry_fitness(request=GeometryFitnessRequest(cameras=cameras, pixels=pixels, config=CameraMatchingConfig()))
    assert result.status is GeometryFitnessStatus.ACCEPTABLE
    assert [camera.observed_points for camera in result.cameras] == [84, 120, 120]


def test_a_corner_past_the_reach_still_counts_in_the_calibration_error() -> None:
    cameras = rig()
    pixels = Triangulator(cameras=cameras).project(np.array([[0.0, 0.0, 2000.0], [100.0, 50.0, 2000.0]]))
    pixels[0, 0] = 640.0 + 639.0, 360.0  # 13.6 px farther out than this lens can put anything
    pixels[2, 0] = np.nan
    errors = corner_errors(cameras, pixels)
    assert errors[0, 0] == pytest.approx(13.6, abs=0.1)
    assert (errors[:, 1] < 1e-6).all()


def test_a_corner_past_the_reach_that_other_cameras_place_counts_its_whole_distance() -> None:
    cameras = rig()
    pixels = Triangulator(cameras=cameras).project(np.array([[0.0, 0.0, 2000.0]]))
    right_place = pixels[0, 0].copy()
    pixels[0, 0] = 640.0 + 639.0, 360.0
    assert corner_errors(cameras, pixels)[0, 0] == pytest.approx(np.linalg.norm(pixels[0, 0] - right_place), abs=1e-6)


def test_the_solver_does_not_stop_on_the_corners_it_can_place(monkeypatch: pytest.MonkeyPatch) -> None:
    cameras = rig()
    rng = np.random.default_rng(1)
    pixels = Triangulator(cameras=cameras).project(rng.uniform([-300.0, -200.0, 1800.0], [300.0, 200.0, 2200.0], (100, 3)))
    pixels[:2, :60] = 4.0, 4.0  # 60 of 100 corners cannot be placed; the other 40 fit exactly
    observations = BoardObservations(
        object_points=np.zeros((100, 3)), corner_ids=np.arange(100, dtype=np.int32),
        rotation_vectors=np.zeros((3, 100, 3)), translation_vectors=np.zeros((3, 100, 3)),
    )
    solves = []
    monkeypatch.setattr(bundle_adjust, "bundle_adjust", lambda *args, **kwargs: solves.append(args))
    bundle_adjust.iterative_bundle_adjustment(cameras, pixels, observations, error_threshold=1.0)
    assert len(solves) > 1


@pytest.mark.parametrize("missing", [0, 1], ids=["no x", "no y"])
def test_half_a_pixel_is_no_pixel(missing: int) -> None:
    cameras = rig()
    points = np.array([[100.0, 50.0, 2000.0], [0.0, 0.0, 2000.0]])
    pixels = Triangulator(cameras=cameras).project(points)
    pixels[0, 0, missing] = np.nan
    placed = Triangulator(cameras=cameras).triangulate(data2d=pixels, config=PLAIN_DLT)
    np.testing.assert_allclose(placed.points_3d, points, atol=1e-6)
