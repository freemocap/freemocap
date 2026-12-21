"""Regression tests for NaN and finite-corner guarding in estimate_pose_points (#934)."""

from unittest.mock import patch

import cv2
import numpy as np

from freemocap.core.tasks.calibration.charuco_board.charuco_board_ops import (
    estimate_pose_points,
    estimate_pose_rows,
    get_object_points,
)
from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition


def _board_and_camera() -> tuple[CharucoBoardDefinition, CameraModel]:
    board = CharucoBoardDefinition.create_test_data_7x5()
    camera = CameraModel(
        id="cam0",
        index=0,
        image_size=(1280, 720),
        intrinsics=CameraIntrinsics(fx=900.0, fy=900.0, cx=640.0, cy=360.0),
        extrinsics=CameraExtrinsics(quaternion_wxyz=[1.0, 0.0, 0.0, 0.0], translation=[0.0, 0.0, 0.0]),
    )
    return board, camera


def _projected_corners(
    board: CharucoBoardDefinition,
    camera: CameraModel,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    obj_points = get_object_points(board)
    true_rvec = np.array([[0.15], [-0.2], [0.05]], dtype=np.float64)
    true_tvec = np.array([[50.0], [-40.0], [1200.0]], dtype=np.float64)
    K = camera.intrinsics.to_camera_matrix()
    D = camera.intrinsics.to_dist_coeffs_5()
    projected, _ = cv2.projectPoints(obj_points, true_rvec, true_tvec, K, D)
    ids = np.arange(len(obj_points), dtype=np.int32)
    return projected, ids, true_rvec, true_tvec


def test_all_nan_row_returns_none_without_calling_solvepnp() -> None:
    board, camera = _board_and_camera()
    n_corners = len(get_object_points(board))
    corners = np.full((n_corners, 1, 2), np.nan, dtype=np.float64)
    ids = np.arange(n_corners, dtype=np.int32)

    with patch("cv2.solvePnP", side_effect=AssertionError("solvePnP must not run on empty rows")):
        rvec, tvec = estimate_pose_points(board, camera, corners, ids)

    assert rvec is None
    assert tvec is None


def test_fewer_than_six_finite_corners_and_empty_rows_return_none() -> None:
    board, camera = _board_and_camera()
    projected, ids, _, _ = _projected_corners(board, camera)

    sparse = np.full_like(projected, np.nan)
    sparse[:5] = projected[:5]
    with patch("cv2.solvePnP", side_effect=AssertionError("solvePnP must not run with < 6 finite corners")):
        assert estimate_pose_points(board, camera, sparse, ids) == (None, None)
        assert estimate_pose_points(board, camera, np.empty((0, 1, 2)), np.empty((0,), dtype=np.int32)) == (None, None)


def test_partially_nan_row_matches_finite_subset_pose() -> None:
    board, camera = _board_and_camera()
    projected, ids, true_rvec, true_tvec = _projected_corners(board, camera)

    keep = np.array([0, 1, 2, 6, 7, 8, 12, 13, 18, 19], dtype=np.int32)
    partial = np.full_like(projected, np.nan)
    partial[keep] = projected[keep]

    rvec_partial, tvec_partial = estimate_pose_points(board, camera, partial, ids)
    rvec_clean, tvec_clean = estimate_pose_points(board, camera, projected[keep], ids[keep])

    assert rvec_partial is not None and tvec_partial is not None
    assert rvec_clean is not None and tvec_clean is not None
    np.testing.assert_allclose(rvec_partial, rvec_clean, atol=1e-9)
    np.testing.assert_allclose(tvec_partial, tvec_clean, atol=1e-9)
    np.testing.assert_allclose(rvec_partial, true_rvec, atol=1e-4)
    np.testing.assert_allclose(tvec_partial, true_tvec, atol=1e-3)


def test_non_finite_solvepnp_output_returns_none() -> None:
    board, camera = _board_and_camera()
    projected, ids, _, _ = _projected_corners(board, camera)

    nan_vec = np.full((3, 1), np.nan, dtype=np.float64)
    with patch("cv2.solvePnP", return_value=(True, nan_vec, nan_vec)):
        rvec, tvec = estimate_pose_points(board, camera, projected, ids)
    assert rvec is None and tvec is None


def test_estimate_pose_rows_marks_only_solvable_rows() -> None:
    board, camera = _board_and_camera()
    projected, ids, _, _ = _projected_corners(board, camera)
    empty = np.full_like(projected, np.nan)

    rows = [
        {"framenum": (0, 0), "corners": empty, "ids": ids},
        {"framenum": (0, 1), "corners": projected, "ids": ids},
        {"framenum": (0, 2), "corners": None, "ids": None},
    ]
    annotated = estimate_pose_rows(board, camera, rows)

    assert annotated[0]["rvec"] is None and annotated[0]["tvec"] is None
    assert annotated[1]["rvec"] is not None and annotated[1]["tvec"] is not None
    assert annotated[2]["rvec"] is None and annotated[2]["tvec"] is None
