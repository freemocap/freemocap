"""Unit tests for the unified triangulation module.

Covers:
  - triangulate_with_outlier_rejection clean-data parity with triangulate_simple
  - triangulate_with_outlier_rejection actually rejects a corrupt camera
  - Triangulator.triangulate dispatches across dict / 3D-array / 4D-array inputs
"""
import numpy as np
import pytest

from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tasks.triangulation.helpers.outlier_rejection import (
    triangulate_with_outlier_rejection,
)
from freemocap.core.tasks.triangulation.helpers.triangulate_simple import triangulate_simple
from freemocap.core.tasks.triangulation.helpers.project_point_to_camera import project_point_to_camera
from freemocap.core.tasks.triangulation.helpers.triangulation_config import TriangulationConfig
from freemocap.core.tasks.triangulation.triangulator import Triangulator


def _make_synthetic_extrinsics() -> tuple[np.ndarray, list[CameraModel]]:
    """4 cameras around a 1m scene cube, looking inward at the origin.

    Returns (extrinsics_mats (4,3,4), CameraModels with identity-like intrinsics).
    """
    rng = np.random.default_rng(42)
    rotations = []
    translations = []
    extrinsics_mats = np.zeros((4, 3, 4), dtype=np.float64)

    # Place cameras at the corners of a square in the XY plane, looking at origin.
    cam_positions = np.array(
        [
            [2.0, 0.0, 0.5],
            [0.0, 2.0, 0.5],
            [-2.0, 0.0, 0.5],
            [0.0, -2.0, 0.5],
        ]
    )

    cameras: list[CameraModel] = []
    for i, pos in enumerate(cam_positions):
        # Rotation that points the camera at the origin
        forward = -pos / np.linalg.norm(pos)
        up = np.array([0.0, 0.0, 1.0])
        right = np.cross(forward, up)
        right = right / np.linalg.norm(right)
        up = np.cross(right, forward)
        # Camera coordinate frame: right (x), -up (y, image y flips), forward (z)
        R = np.stack([right, -up, forward], axis=0)
        t = -R @ pos
        extrinsics_mats[i, :, :3] = R
        extrinsics_mats[i, :, 3] = t
        rotations.append(R)
        translations.append(t)

        cameras.append(
            CameraModel(
                id=f"cam_{i}",
                index=i,
                image_size=(640, 480),
                intrinsics=CameraIntrinsics(fx=500.0, fy=500.0, cx=320.0, cy=240.0),
                extrinsics=CameraExtrinsics.from_rodrigues(
                    rvec=np.asarray(__import__("cv2").Rodrigues(R)[0]).ravel(),
                    tvec=t,
                ),
            )
        )
    return extrinsics_mats, cameras


def _project_normalized(point_3d: np.ndarray, extrinsics_mats: np.ndarray) -> np.ndarray:
    """Project a single 3D point through each camera's [R|t] -> normalized 2D."""
    return np.array(
        [project_point_to_camera(point_3d=point_3d, extrinsics_mat=mat) for mat in extrinsics_mats]
    )


@pytest.mark.parametrize("normalized", [False, True])
@pytest.mark.parametrize("reject_outliers", [False, True])
def test_triangulator_skips_nonfinite_observations(normalized: bool, reject_outliers: bool):
    extrinsics, cameras = _make_synthetic_extrinsics()
    triangulator = Triangulator(cameras=cameras)
    truth = np.array([0.1, 0.2, 0.3])
    if normalized:
        point = _project_normalized(point_3d=truth, extrinsics_mats=extrinsics)
    else:
        point = triangulator.project(points_3d=truth[None, :])[:, 0]

    observations = np.repeat(point[:, None, :], 4, axis=1)
    observations[0, 0, 1] = np.nan
    observations[1, 1, 0] = -np.inf
    observations[:3, 2, 1] = np.inf  # Only one camera left for this point.
    observations.flags.writeable = False
    observed = np.isfinite(observations).all(axis=-1)
    result = triangulator.triangulate(
        data2d=observations,
        assume_undistorted_normalized=normalized,
        config=TriangulationConfig(use_outlier_rejection=reject_outliers),
    )

    np.testing.assert_allclose(result.points_3d[[0, 1, 3]], np.tile(truth, (3, 1)), atol=1e-9)
    assert np.isnan(result.points_3d[2]).all()
    assert result.diagnostics is not None
    np.testing.assert_array_equal(result.diagnostics.observed, observed)
    usable = observed & (observed.sum(axis=0) >= 2)
    np.testing.assert_array_equal(np.isnan(result.per_camera_weights.T), ~usable)
    np.testing.assert_array_equal(np.isnan(result.reprojection_error), ~usable)
    np.testing.assert_allclose(result.reprojection_error[usable], 0.0, atol=1e-9)


def test_outlier_rejection_clean_data_matches_simple_dlt():
    """With perfectly clean observations the outlier-rejection method should match simple DLT
    and return uniform per-camera weights (all 1.0 - the early-exit branch)."""
    extrinsics_mats, _ = _make_synthetic_extrinsics()
    truth = np.array([0.1, 0.2, 0.3])
    obs = _project_normalized(point_3d=truth, extrinsics_mats=extrinsics_mats)

    p3d_simple = triangulate_simple(points=obs, extrinsics_mats=extrinsics_mats)
    p3d_robust, weights = triangulate_with_outlier_rejection(
        points_2d=obs,
        extrinsics_mats=extrinsics_mats,
        target_reprojection_error=1e-3,
    )

    np.testing.assert_allclose(p3d_simple, truth, atol=1e-9)
    np.testing.assert_allclose(p3d_robust, truth, atol=1e-9)
    np.testing.assert_allclose(p3d_robust, p3d_simple, atol=1e-9)
    # Early-exit branch returns uniform 1.0 weights.
    np.testing.assert_allclose(weights, 1.0)


def test_outlier_rejection_recovers_from_corrupt_camera():
    """If one camera's observation is corrupted, the recovered 3D point should be closer to
    ground truth than plain DLT, and the corrupt camera's weight should be lowest."""
    extrinsics_mats, _ = _make_synthetic_extrinsics()
    truth = np.array([0.1, 0.2, 0.3])
    obs = _project_normalized(point_3d=truth, extrinsics_mats=extrinsics_mats)

    corrupt_idx = 2
    obs_corrupt = obs.copy()
    obs_corrupt[corrupt_idx] += np.array([0.5, 0.5])  # large normalized-coord offset

    p3d_simple = triangulate_simple(points=obs_corrupt, extrinsics_mats=extrinsics_mats)
    p3d_robust, weights = triangulate_with_outlier_rejection(
        points_2d=obs_corrupt,
        extrinsics_mats=extrinsics_mats,
        target_reprojection_error=0.001,
        maximum_cameras_to_drop=1,
    )

    err_simple = float(np.linalg.norm(p3d_simple - truth))
    err_robust = float(np.linalg.norm(p3d_robust - truth))
    assert err_robust < err_simple, (
        f"Outlier rejection should beat plain DLT on corrupt input; "
        f"err_simple={err_simple}, err_robust={err_robust}"
    )

    # The corrupt camera should carry the lowest weight.
    other_weights = np.delete(weights, corrupt_idx)
    assert weights[corrupt_idx] < float(np.min(other_weights)), (
        f"Corrupt camera weight ({weights[corrupt_idx]}) should be < min of others "
        f"({float(np.min(other_weights))}); got weights={weights}"
    )


def test_triangulator_dispatch_across_input_shapes():
    """All three input shapes (dict, 3D, 4D) should produce the same 3D points;
    use_outlier_rejection True/False should match within 1e-9 on clean data."""
    _, cameras = _make_synthetic_extrinsics()
    triangulator = Triangulator(cameras=cameras)

    truth = np.array([10.0, 20.0, 30.0])  # in mm-ish scale, doesn't matter

    # Project through each camera's full intrinsics+extrinsics into pixel coords.
    pixel_obs = triangulator.project(points_3d=truth.reshape(1, 3))  # (n_cameras, 1, 2)

    # Build the three input shapes:
    arr_3d = pixel_obs.reshape(triangulator.n_cameras, 1, 2)             # (n_cameras, n_points=1, 2)
    arr_4d = pixel_obs.reshape(triangulator.n_cameras, 1, 1, 2)          # (n_cameras, n_frames=1, n_points=1, 2)
    dict_input = {
        cam.id: pixel_obs[i].reshape(1, 1, 2)  # (n_frames, n_points, 2)
        for i, cam in enumerate(triangulator.cameras)
    }

    cfg_off = TriangulationConfig(use_outlier_rejection=False)
    cfg_on = TriangulationConfig(use_outlier_rejection=True, target_reprojection_error=1e-3)

    res_3d = triangulator.triangulate(data2d=arr_3d, config=cfg_off)
    res_4d = triangulator.triangulate(data2d=arr_4d, config=cfg_off)
    res_dict = triangulator.triangulate(data2d=dict_input, config=cfg_off)
    res_or = triangulator.triangulate(data2d=arr_3d, config=cfg_on)

    assert res_3d.points_3d.shape == (1, 3)
    assert res_4d.points_3d.shape == (1, 1, 3)
    assert res_dict.points_3d.shape == (1, 1, 3)
    assert res_or.points_3d.shape == (1, 3)

    np.testing.assert_allclose(res_3d.points_3d.ravel(), truth, atol=1e-6)
    np.testing.assert_allclose(res_4d.points_3d.ravel(), truth, atol=1e-6)
    np.testing.assert_allclose(res_dict.points_3d.ravel(), truth, atol=1e-6)
    np.testing.assert_allclose(res_or.points_3d.ravel(), res_3d.points_3d.ravel(), atol=1e-9)
