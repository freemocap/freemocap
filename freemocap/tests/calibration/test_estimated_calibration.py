"""Cameras estimated during a calibration recording take the place of the loaded calibration until it ends."""

import os
from pathlib import Path

import numpy as np
import pytest
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.streaming.message_model import CameraCalibrationMatch
from freemocap.core.tasks.calibration.shared.calibration_camera_binding import CalibrationMatchKind
from freemocap.core.tasks.calibration.shared.calibration_result import CalibrationResult
from freemocap.core.tasks.calibration.shared.calibration_state import CalibrationStateTracker
from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tasks.triangulation.triangulator import Triangulator
from freemocap.tests.calibration.simulated_rig import BOARD, board_observation

LIVE = {"cam0": 0, "cam1": 1, "cam2": 2}


def cameras(*, apart_mm: float, names: tuple[str, ...] = tuple(LIVE)) -> tuple[CameraModel, ...]:
    return tuple(
        CameraModel(
            id=name, index=index, image_size=(1280, 720),
            intrinsics=CameraIntrinsics(fx=900.0, fy=900.0, cx=640.0, cy=360.0),
            extrinsics=CameraExtrinsics(quaternion_wxyz=[1.0, 0, 0, 0], translation=[-apart_mm * index, 0, 0]),
        )
        for index, name in enumerate(names)
    )


def save_calibration(path: Path, *, apart_mm: float) -> None:
    CalibrationResult(
        cameras=list(cameras(apart_mm=apart_mm)), board=CharucoBoardDefinition.create_letter_size_5x3(),
        reprojection_error_px=0.5, initial_cost=1.0, final_cost=0.1, n_iterations=10, time_seconds=1.0,
        n_observations_used=100, n_observations_rejected=0,
    ).save_toml(path)


@pytest.fixture
def tracker(tmp_path: Path) -> CalibrationStateTracker:
    path = tmp_path / "loaded.toml"
    save_calibration(path, apart_mm=100.0)
    tracker = CalibrationStateTracker.create_and_try_load(calibration_toml_path=path)
    tracker.bind_live_cameras(live_camera_indices=LIVE)
    assert tracker.is_applicable()
    return tracker


def test_the_loaded_calibration_is_put_aside(tracker: CalibrationStateTracker) -> None:
    tracker.begin_estimate()
    assert not tracker.is_applicable() and tracker.binding is None
    save_calibration(tracker._configured_path, apart_mm=555.0)
    os.utime(tracker._configured_path, (1, 1))
    assert not tracker.check_for_update()
    assert not tracker.is_applicable()


def test_only_placed_cameras_are_bound_and_used(tracker: CalibrationStateTracker) -> None:
    tracker.begin_estimate()
    placed = cameras(apart_mm=400.0, names=("cam0", "cam1"))
    tracker.install_estimate(cameras=placed, live_camera_ids=tuple(LIVE))
    assert tracker.is_applicable()
    assert tracker.binding.kind is CalibrationMatchKind.ESTIMATED
    assert {name: model and model.id for name, model in tracker.binding.by_live_id.items()} == {
        "cam0": "cam0", "cam1": "cam1", "cam2": None}
    assert CameraCalibrationMatch(tracker.binding.kind.value) is CameraCalibrationMatch.ESTIMATED

    board = BOARD.corner_positions_board_frame + [0.0, 0.0, 2000.0]
    pixels = Triangulator(cameras=list(cameras(apart_mm=400.0))).project(board)
    result = tracker.try_angulate(frame_number=0, max_reprojection_error_px=10.0, frame_observations_by_camera={
        name: board_observation(frame_number=0, corners_px=pixels[index]) for name, index in LIVE.items()})
    np.testing.assert_allclose(result.points.data_values[:BOARD.n_corners], board, atol=1e-6)
    assert result.diagnostics.source_ids == ("cam0", "cam1")


def test_a_later_estimate_replaces_the_earlier_one(tracker: CalibrationStateTracker) -> None:
    tracker.begin_estimate()
    for apart_mm in (400.0, 410.0):
        tracker.install_estimate(cameras=cameras(apart_mm=apart_mm), live_camera_ids=tuple(LIVE))
    assert tracker.triangulator.cameras[2].extrinsics.translation[0] == -820.0


def test_the_file_is_loaded_again_when_the_recording_ends(tracker: CalibrationStateTracker) -> None:
    tracker.begin_estimate()
    tracker.install_estimate(cameras=cameras(apart_mm=400.0), live_camera_ids=tuple(LIVE))
    tracker.end_estimate()
    tracker.bind_live_cameras(live_camera_indices=LIVE)
    assert tracker.is_applicable() and tracker.binding.kind is CalibrationMatchKind.EXACT
    assert tracker.triangulator.cameras[2].extrinsics.translation[0] == -200.0
    assert not tracker.check_for_update()


def test_ending_without_any_calibration_on_disk_leaves_none(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from freemocap.core.tasks.calibration.shared import calibration_paths
    monkeypatch.setattr(calibration_paths, "get_last_successful_calibration_toml_path", lambda: tmp_path / "none.toml")
    tracker = CalibrationStateTracker.create_and_try_load()
    tracker.begin_estimate()
    tracker.install_estimate(cameras=cameras(apart_mm=400.0), live_camera_ids=tuple(LIVE))
    tracker.end_estimate()
    assert not tracker.is_valid and tracker.binding is None


def test_another_file_chosen_meanwhile_is_loaded_at_the_end(tracker: CalibrationStateTracker, tmp_path: Path) -> None:
    other = tmp_path / "other.toml"
    save_calibration(other, apart_mm=300.0)
    tracker.begin_estimate()
    assert not tracker.set_source_path(other)
    assert not tracker.is_valid
    tracker.end_estimate()
    assert tracker.calibration_path == other
    assert tracker.triangulator.cameras[2].extrinsics.translation[0] == -600.0
