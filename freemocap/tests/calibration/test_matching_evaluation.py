"""Initial-binding checks and permutation recovery on held-out observations."""

from dataclasses import replace

import numpy as np

from freemocap.core.tasks.calibration.camera_matching.matching_evaluation import match_camera_geometry
from freemocap.core.tasks.calibration.camera_matching.matching_models import (
    CameraMatchingConfig,
    CameraMatchingRequest,
    CameraMatchingStatus,
)
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
from freemocap.core.tasks.triangulation.triangulator import Triangulator
from freemocap.tests.calibration.test_matching_fitness import camera_rig, observations


def matching_request() -> CameraMatchingRequest:
    cameras = camera_rig()
    return CameraMatchingRequest(
        source_ids=("arbitrary renamed.mov", "another video.mp4", "a.3.avi"),
        image_sizes=tuple(camera.image_size for camera in cameras),
        cameras=cameras, pixels=observations(cameras), initial_assignment=(0, 1, 2), config=CameraMatchingConfig(),
    )


def test_healthy_initial_binding_does_not_search() -> None:
    result = match_camera_geometry(request=matching_request())
    assert result.status is CameraMatchingStatus.INITIAL_ACCEPTED
    assert result.search is None


def test_renamed_permuted_sources_recover_fixed_geometry() -> None:
    request = matching_request()
    result = match_camera_geometry(request=replace(request, pixels=request.pixels[[2, 0, 1]]))
    assert result.status is CameraMatchingStatus.MATCHED
    assert result.assignment == (2, 0, 1)
    assert result.search is not None and result.search.complete


def test_a_camera_whose_lens_cannot_make_the_pixels_is_only_a_bad_match() -> None:
    cameras = [camera.model_copy(deep=True) for camera in camera_rig()]
    for camera, position_mm in zip(cameras, (0.0, 400.0, 1700.0)):
        camera.extrinsics = camera.extrinsics.model_copy(update={"translation": np.array([-position_mm, 0.0, 0.0])})
    # The person stands in front of the last camera and near the image edge of the others, 380 to 615 px from the centre.
    # The last lens ends 346 px out, so nothing the other cameras recorded can be tried on it.
    cameras[2].intrinsics = CameraIntrinsics(fx=900.0, fy=920.0, cx=640.0, cy=360.0, k1=-1.0)
    points = np.random.default_rng(5).uniform([1700.0, -300.0, 2700.0], [1900.0, 300.0, 3100.0], (12, 10, 3))
    pixels = Triangulator(cameras=cameras).project(points.reshape(-1, 3)).reshape(3, 12, 10, 2)
    request = replace(matching_request(), cameras=tuple(cameras), pixels=pixels[[2, 0, 1]])
    result = match_camera_geometry(request=request)
    assert result.status is CameraMatchingStatus.MATCHED
    assert result.assignment == (2, 0, 1)


def test_missing_tracks_preserve_initial_attempt_without_search() -> None:
    request = matching_request()
    result = match_camera_geometry(request=replace(request, pixels=np.full_like(request.pixels, np.nan)))
    assert result.status is CameraMatchingStatus.INSUFFICIENT
    assert result.assignment == request.initial_assignment
    assert result.search is None


def test_disabling_search_preserves_available_binding() -> None:
    request = matching_request()
    result = match_camera_geometry(request=replace(request, config=CameraMatchingConfig(automatically_match=False)))
    assert result.status is CameraMatchingStatus.DISABLED
    assert result.assignment == request.initial_assignment
    assert result.search is None


def test_validation_rejects_search_winner_with_inconsistent_later_frames() -> None:
    request = matching_request()
    pixels = request.pixels[[2, 0, 1]].copy()
    pixels[:, 1::2] = request.pixels[:, 1::2]
    result = match_camera_geometry(request=replace(request, pixels=pixels))
    assert result.status in (CameraMatchingStatus.POOR, CameraMatchingStatus.AMBIGUOUS)
    assert result.search is not None


def test_search_limit_retains_best_effort_candidate_without_certifying_it() -> None:
    request = matching_request()
    result = match_camera_geometry(request=replace(
        request, initial_assignment=None, config=CameraMatchingConfig(maximum_search_nodes=4),
    ))
    assert result.status is CameraMatchingStatus.SEARCH_LIMIT
    assert result.assignment is not None
    assert result.search is not None and not result.search.complete
