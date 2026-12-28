"""Geometry fitness distinguishes missing detections from incompatible geometry."""

import re

import numpy as np
import pytest
from numpy.typing import NDArray

from freemocap.core.tasks.calibration.camera_matching.matching_fitness import evaluate_geometry_fitness
from freemocap.core.tasks.calibration.camera_matching.matching_models import (
    AssignmentSearchResult,
    CameraFitness,
    CameraMatchingConfig,
    CameraMatchingResult,
    CameraMatchingStatus,
    GeometryFitness,
    GeometryFitnessRequest,
    GeometryFitnessStatus,
    ScoredAssignment,
    format_matching_result,
)
from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tasks.triangulation.triangulator import Triangulator


def camera_rig() -> tuple[CameraModel, ...]:
    return tuple(
        CameraModel(
            id=f"camera {index}", index=index, image_size=(1280, 720),
            intrinsics=CameraIntrinsics(fx=900.0, fy=920.0, cx=640.0, cy=360.0, k1=-0.05),
            extrinsics=CameraExtrinsics(quaternion_wxyz=[1.0, 0.0, 0.0, 0.0], translation=translation),
        )
        for index, translation in enumerate(([0.0, 0.0, 0.0], [-700.0, 100.0, 0.0], [200.0, -600.0, 100.0]))
    )


def observations(cameras: tuple[CameraModel, ...]) -> NDArray[np.float64]:
    points = np.random.default_rng(17).uniform([-500.0, -300.0, 2500.0], [500.0, 300.0, 3500.0], (12, 10, 3))
    return Triangulator(cameras=list(cameras)).project(points.reshape(-1, 3)).reshape(len(cameras), 12, 10, 2)


def test_distorted_non_square_views_accept_correct_geometry() -> None:
    cameras = camera_rig()
    result = evaluate_geometry_fitness(request=GeometryFitnessRequest(
        cameras=cameras, pixels=observations(cameras), config=CameraMatchingConfig(),
    ))
    assert result.status is GeometryFitnessStatus.ACCEPTABLE
    assert all(item.valid_fraction == 1.0 and item.p90_error < 0.01 for item in result.cameras)


def test_wrong_assignment_is_poor_but_preserves_diagnostics() -> None:
    cameras = camera_rig()
    result = evaluate_geometry_fitness(request=GeometryFitnessRequest(
        cameras=cameras, pixels=observations(cameras)[[1, 0, 2]], config=CameraMatchingConfig(),
    ))
    assert result.status is GeometryFitnessStatus.POOR
    assert len(result.cameras) == len(cameras)


def test_missing_detections_do_not_imply_wrong_geometry() -> None:
    cameras = camera_rig()
    pixels = observations(cameras)
    pixels[1:] = np.nan
    result = evaluate_geometry_fitness(request=GeometryFitnessRequest(
        cameras=cameras, pixels=pixels, config=CameraMatchingConfig(),
    ))
    assert result.status is GeometryFitnessStatus.INSUFFICIENT


def test_isolated_missing_frame_does_not_reject_assignment() -> None:
    cameras = camera_rig()
    pixels = observations(cameras)
    pixels[:, 4] = np.nan
    result = evaluate_geometry_fitness(request=GeometryFitnessRequest(
        cameras=cameras, pixels=pixels, config=CameraMatchingConfig(),
    ))
    assert result.status is GeometryFitnessStatus.ACCEPTABLE


def test_invalid_coordinate_pair_fails_at_boundary() -> None:
    cameras = camera_rig()
    pixels = observations(cameras)
    pixels[0, 0, 0, 0] = np.nan
    with pytest.raises(ValueError, match="both pixel"):
        GeometryFitnessRequest(cameras=cameras, pixels=pixels, config=CameraMatchingConfig())


def test_parallel_rays_cannot_pass_with_small_pixel_error() -> None:
    cameras = camera_rig()
    pixels = np.broadcast_to(np.array([640.0, 360.0]), (3, 12, 10, 2)).copy()
    result = evaluate_geometry_fitness(request=GeometryFitnessRequest(
        cameras=cameras, pixels=pixels, config=CameraMatchingConfig(),
    ))
    assert result.status is GeometryFitnessStatus.POOR
    assert all(item.valid_fraction == 0.0 for item in result.cameras)


def test_one_bad_tracking_frame_does_not_reject_healthy_window() -> None:
    cameras = camera_rig()
    pixels = observations(cameras)
    pixels[:, 4] = pixels[[1, 2, 0], 4]
    result = evaluate_geometry_fitness(request=GeometryFitnessRequest(
        cameras=cameras, pixels=pixels, config=CameraMatchingConfig(),
    ))
    assert result.status is GeometryFitnessStatus.ACCEPTABLE


def test_fitness_prints_a_row_per_camera_with_three_decimals() -> None:
    text = str(GeometryFitness(status=GeometryFitnessStatus.ACCEPTABLE, mean_cost=0.014444919467816819, cameras=(
        CameraFitness(camera_id="8752", observed_points=333, qualifying_frames=12, valid_fraction=0.98765,
                      median_error=0.43736755934333654, p90_error=0.9285144459693638),
        # As a number, this camera id would be a 3 with 59 zeros.
        CameraFitness(camera_id="3e59", observed_points=360, qualifying_frames=11, valid_fraction=1.0,
                      median_error=0.3641548034159283, p90_error=float("inf")),
    )))
    rows = [line.split() for line in text.splitlines()]
    assert ["8752", "333", "12", "0.988", "0.437", "0.929"] in rows
    assert ["3e59", "360", "11", "1.000", "0.364", "inf"] in rows
    assert "acceptable" in text and "0.014" in text
    assert not re.search(r"\.\d{4}", text)


def test_fitness_without_enough_evidence_prints_its_status() -> None:
    text = str(GeometryFitness(status=GeometryFitnessStatus.INSUFFICIENT, cameras=()))
    assert "insufficient" in text and "None" not in text


def test_human_pose_scale_noise_passes_default_assignment_gates() -> None:
    cameras = camera_rig()
    rng = np.random.default_rng(42)
    # ~5 px std noise on 1280x720 (~3.4 normalized px) matches typical RTMPose human-keypoint error.
    pixels = observations(cameras) + rng.normal(0.0, 5.0, size=(len(cameras), 12, 10, 2))
    result = evaluate_geometry_fitness(request=GeometryFitnessRequest(
        cameras=cameras, pixels=pixels, config=CameraMatchingConfig(),
    ))
    assert result.status is GeometryFitnessStatus.ACCEPTABLE


def test_thresholds_print_one_per_line_with_three_decimals() -> None:
    lines = [line.rsplit(maxsplit=1) for line in str(CameraMatchingConfig()).splitlines()]
    assert len(lines) == len(CameraMatchingConfig.model_fields)
    assert ["minimum valid fraction", "0.800"] in lines
    assert ["maximum median error", "10.000"] in lines
    assert ["maximum p90 error", "25.000"] in lines
    assert ["minimum frames", "6"] in lines
    assert ["failure policy", "continue"] in lines


def test_formatted_poor_result_names_failed_cameras_gates_and_raw_pixels() -> None:
    cameras = camera_rig()
    cameras = tuple(
        camera.model_copy(update={"id": camera_id})
        for camera, camera_id in zip(cameras, ("8752", "3e59", "2ddf"), strict=True)
    )
    config = CameraMatchingConfig()
    fitness = GeometryFitness(
        status=GeometryFitnessStatus.POOR,
        mean_cost=0.412,
        cameras=(
            CameraFitness("8752", observed_points=756, qualifying_frames=12, valid_fraction=1.0,
                          median_error=1.333, p90_error=6.248),
            CameraFitness("3e59", observed_points=624, qualifying_frames=12, valid_fraction=0.75,
                          median_error=14.2, p90_error=31.0),
            CameraFitness("2ddf", observed_points=761, qualifying_frames=12, valid_fraction=1.0,
                          median_error=3.497, p90_error=float("inf")),
        ),
    )
    result = CameraMatchingResult(
        status=CameraMatchingStatus.POOR,
        assignment=(0, 1, 2),
        fitness=fitness,
        search=AssignmentSearchResult(
            best=ScoredAssignment(camera_indices=(0, 1, 2), mean_cost=0.412),
            runner_up=ScoredAssignment(camera_indices=(1, 0, 2), mean_cost=0.980),
            complete=True,
            expanded_nodes=14,
        ),
    )
    text = format_matching_result(
        result=result, source_ids=("8752", "3e59", "2ddf"), cameras=cameras, config=config,
    )
    assert "2/3 cameras failed gates: 3e59, 2ddf" in text
    assert "best cost 0.412 vs runner-up 0.980 (gap 0.568, min 0.050; 14 nodes)" in text
    assert "3e59" in text and "FAIL: valid, median, p90" in text
    assert "FAIL: p90" in text
    assert "1.33 (2.0 px)" in text
    assert "Median (<=10.0)" in text and "p90 (<=25.0)" in text and "Valid (>=80%)" in text
    assert not re.search(r"\.\d{4}", text)
    assert max(map(len, text.splitlines())) <= 120
