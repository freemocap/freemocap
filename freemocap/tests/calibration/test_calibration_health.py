"""The board distances in the calibration log measure the calibration, not the lens."""

import numpy as np
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.tasks.calibration.charuco_board.charuco_board_ops import get_object_points
from freemocap.core.tasks.calibration.charuco_board.charuco_corners import (
    CharucoCornersObservation,
    CornerObservation,
)
from freemocap.core.tasks.calibration.shared.calibration_result import CalibrationResult
from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tasks.calibration.shared.compare_calibrations import compute_calibration_health
from freemocap.core.tasks.triangulation.triangulator import Triangulator


def test_exact_corners_seen_through_a_wide_lens_give_exact_distances() -> None:
    board = CharucoBoardDefinition(squares_x=7, squares_y=5, square_length_mm=58.0)
    cameras = [
        CameraModel(
            id=name, index=index, image_size=(1280, 720),
            intrinsics=CameraIntrinsics(fx=900.0, fy=900.0, cx=640.0, cy=360.0, k1=-0.3),
            extrinsics=CameraExtrinsics.from_rodrigues(rvec=np.zeros(3), tvec=np.array([-position_mm, 0.0, 0.0])),
        )
        for index, (name, position_mm) in enumerate({"left": -300.0, "right": 300.0}.items())
    ]
    corners_3d = get_object_points(board).reshape(-1, 3) + np.array([100.0, 100.0, 1500.0])
    observations = [
        CharucoCornersObservation(camera_name=camera.id, frame_index=0, corners=[
            CornerObservation(corner_id=corner, pixel_xy=pixel) for corner, pixel in enumerate(pixels)
        ])
        for camera, pixels in zip(cameras, Triangulator(cameras=cameras).project(corners_3d))
    ]
    result = CalibrationResult(
        cameras=cameras, board=board, reprojection_error_px=0.0, initial_cost=0.0, final_cost=0.0, n_iterations=0,
        time_seconds=0.0, n_observations_used=0, n_observations_rejected=0,
    )
    health = compute_calibration_health(result=result, label="exact", all_observations=observations)
    assert health.board_reconstruction is not None
    assert health.board_reconstruction.n_distance_measurements == 38
    assert health.board_reconstruction.max_abs_error_mm < 0.001
