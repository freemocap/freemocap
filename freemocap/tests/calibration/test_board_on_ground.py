"""One click makes the board, where it lies, the ground plane: of the calibration in use, of the live estimate and of the
calibration made from the next recording."""

import contextlib
import io
import os
from pathlib import Path

import cv2
import numpy as np
import pytest
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.pipeline.posthoc.video_group_helper import VideoMetadata
from freemocap.core.reconstruction.reference_transform import ReferenceTransform
from freemocap.core.tasks.calibration.anipose_calibration.run_anipose_calibration import run_anipose_calibration
from freemocap.core.tasks.calibration.live_capture.board_now import BoardNow
from freemocap.core.tasks.calibration.live_capture.live_capture import LiveCapture
from freemocap.core.tasks.calibration.shared import calibration_paths, calibration_update
from freemocap.core.tasks.calibration.shared.board_on_ground import BoardOnGround
from freemocap.core.tasks.calibration.shared.calibration_result import CalibrationResult
from freemocap.core.tasks.calibration.shared.calibration_state import CalibrationStateTracker
from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.tests.calibration.simulated_rig import (
    BOARD,
    CAMERA_HEIGHT_MM,
    FOCAL_LENGTH_PX,
    IMAGE_SIZE,
    K1,
    board_observation,
    simulated_recording,
)

CAMERA_IDS = ("left", "middle", "right", "back")
ON_THE_GROUND = simulated_recording(on_the_ground=20, waved=0, seed=9).corners_px
ELSEWHERE_MM = np.array([700.0, -300.0, 250.0])


def see(now: BoardNow, corners_px: np.ndarray, *, first_frame: int = 0) -> BoardNow:
    for index in range(corners_px.shape[1]):
        frame = first_frame + index
        now.add_frame(frame_number=frame, observations={
            camera_id: board_observation(frame_number=frame, corners_px=corners_px[camera, index])
            for camera, camera_id in enumerate(CAMERA_IDS)})
    return now


def on_the_ground() -> BoardOnGround:
    return see(BoardNow(), ON_THE_GROUND).on_ground(board=BOARD)


# ---- the click ----


def test_the_click_takes_the_mean_since_the_board_has_been_lying_still() -> None:
    now = see(see(BoardNow(), simulated_recording(waved=8).corners_px), ON_THE_GROUND, first_frame=8)
    taken = now.on_ground(board=BOARD)
    assert (taken.squares_x, taken.squares_y) == (7, 5) and taken.fits(BOARD)
    np.testing.assert_allclose(taken.pixels(camera_ids=CAMERA_IDS), np.nanmean(ON_THE_GROUND, axis=1), atol=1e-9)


def test_a_board_in_the_hand_is_taken_where_it_is_right_now() -> None:
    waved = simulated_recording(waved=60).corners_px
    last = int(np.flatnonzero(np.isfinite(waved[:, :, 0, 0]).sum(axis=0) >= 2)[-1])
    taken = see(BoardNow(), waved[:, :last + 1]).on_ground(board=BOARD).pixels(camera_ids=CAMERA_IDS)
    off_px = np.linalg.norm(taken - waved[:, last], axis=-1)
    assert np.nanmax(off_px) < 12, "not smeared over the way it came"


def test_one_frame_in_which_the_board_was_missed_does_not_matter() -> None:
    missed = ON_THE_GROUND.copy()
    missed[1:, -1] = np.nan
    np.testing.assert_allclose(see(BoardNow(), missed).on_ground(board=BOARD).pixels(camera_ids=CAMERA_IDS),
                               np.nanmean(ON_THE_GROUND[:, :-1], axis=1), atol=1e-9)


@pytest.mark.parametrize("seen_by", [0, 1])
def test_fewer_than_two_cameras_cannot_tell_where_the_board_is(seen_by: int) -> None:
    corners = ON_THE_GROUND.copy()
    corners[seen_by:] = np.nan
    with pytest.raises(ValueError, match="two cameras"):
        see(BoardNow(), corners).on_ground(board=BOARD)
    with pytest.raises(ValueError, match="two cameras"):
        BoardNow().on_ground(board=BOARD)


def test_a_board_that_was_carried_away_is_no_longer_there() -> None:
    at_s = 0.0
    now = see(BoardNow(clock=lambda: at_s), ON_THE_GROUND)
    at_s = 0.9
    assert now.on_ground(board=BOARD).fits(BOARD)
    at_s = 1.1
    with pytest.raises(ValueError, match="two cameras"):
        now.on_ground(board=BOARD)


def test_it_is_kept_with_the_recording_it_belongs_to(tmp_path: Path) -> None:
    recording = RecordingInfo(recording_directory=str(tmp_path), recording_name="walk")
    assert BoardOnGround.load(recording_info=recording) is None
    taken = on_the_ground()
    taken.save(recording_info=recording)
    assert BoardOnGround.load(recording_info=recording) == taken
    assert not taken.fits(CharucoBoardDefinition(squares_x=5, squares_y=3, square_length_mm=58.0))


# ---- the calibration made from a recording ----


def calibrated(tmp_path: Path, *, board_on_ground: BoardOnGround | None, corners_px: np.ndarray) -> CalibrationResult:
    frames = [{camera_id: board_observation(frame_number=frame, corners_px=corners_px[camera, frame])
               for camera, camera_id in enumerate(CAMERA_IDS)} for frame in range(corners_px.shape[1])]
    video = VideoMetadata(file_path=tmp_path / "video.mp4", width=IMAGE_SIZE[0], height=IMAGE_SIZE[1], fps=30.0,
                          frame_count=len(frames), fourcc="", duration_seconds=10.0, end_frame=len(frames))
    with contextlib.redirect_stdout(io.StringIO()):
        result, _ = run_anipose_calibration(
            charuco_observations_by_frame=frames, board=BOARD, video_metadata=dict.fromkeys(CAMERA_IDS, video),
            recording_info=RecordingInfo(recording_directory=str(tmp_path), recording_name="walk"),
            use_charuco_as_groundplane=True, board_on_ground=board_on_ground)
    return result


def test_a_finished_calibration_stands_on_the_board_that_was_set_and_not_where_it_was_held_still(tmp_path: Path) -> None:
    waved = simulated_recording(waved=200).corners_px
    seen_by_two = int(np.flatnonzero(np.isfinite(waved[:, :, 0, 0]).sum(axis=0) >= 2)[0])
    held_still = np.concatenate([np.repeat(waved[:, seen_by_two:seen_by_two + 1], 40, axis=1), waved], axis=1)
    assert not calibrated(tmp_path, board_on_ground=None, corners_px=waved).aligned
    in_the_air = calibrated(tmp_path, board_on_ground=None, corners_px=held_still)
    assert in_the_air.aligned and max(abs(height - CAMERA_HEIGHT_MM) for height in heights(in_the_air)) > 300
    for corners in (waved, held_still):
        result = calibrated(tmp_path, board_on_ground=on_the_ground(), corners_px=corners)
        assert result.aligned and result.alignment_method == "charuco" and len(result.transformation_history) == 1
        # The solver does not see the board on the ground, so 2.5 m away from it this is as level as the cameras come out.
        np.testing.assert_allclose(heights(result), CAMERA_HEIGHT_MM, atol=60)


def test_a_board_set_before_a_camera_was_moved_is_left_out(tmp_path: Path) -> None:
    moved = ON_THE_GROUND.copy()
    moved[1] += [80.0, -50.0]
    stale = see(BoardNow(), moved).on_ground(board=BOARD)
    assert not calibrated(tmp_path, board_on_ground=stale, corners_px=simulated_recording(waved=200).corners_px).aligned


# ---- the live estimate ----


def test_the_cameras_of_a_recording_stand_on_it_as_soon_as_they_have_a_place(tmp_path: Path) -> None:
    waved = simulated_recording(waved=150)
    capture = LiveCapture(
        recording_info=RecordingInfo(recording_directory=str(tmp_path), recording_name="rec"), board=BOARD,
        camera_indices={name: i for i, name in enumerate(CAMERA_IDS)}, image_sizes=dict.fromkeys(CAMERA_IDS, IMAGE_SIZE),
        align_to_ground_plane=False)
    assert capture.status().ground_plane is None
    placed: list = []
    for frame in range(waved.corners_px.shape[1]):
        if frame == 100:
            assert placed and abs(placed[-1].cameras[0].world_position[2]) < 1e-6, "the first camera is the origin"
            capture.set_ground_plane(on_the_ground())
        estimate = capture.update(frame_number=frame, observations={
            name: board_observation(frame_number=frame, corners_px=waved.corners_px[i, frame]) for i, name in enumerate(CAMERA_IDS)})
        if capture._lens is not None:
            capture._lens.exception(timeout=10)
        if estimate is not None:
            placed.append(estimate)
        if frame == 100:
            assert estimate is not None and estimate.moved_far, "at once, not when the board is somewhere new"
    ground = capture.status().ground_plane
    capture.close()
    assert ground.set_by_user and ground.applied
    np.testing.assert_allclose([camera.world_position[2] for camera in placed[-1].cameras], CAMERA_HEIGHT_MM, atol=150)


# ---- the calibration in use ----


def saved_calibration(path: Path) -> CalibrationResult:
    """Exactly right, but with its origin above and beside the ground."""
    cameras = []
    for index, pose in enumerate(simulated_recording(on_the_ground=1, waved=0).world_to_camera):
        shifted = CameraExtrinsics.from_rodrigues(
            rvec=cv2.Rodrigues(pose[:3, :3])[0].ravel(), tvec=pose[:3, 3] + pose[:3, :3] @ ELSEWHERE_MM)
        cameras.append(CameraModel(
            id=CAMERA_IDS[index], index=index, image_size=IMAGE_SIZE,
            intrinsics=CameraIntrinsics(fx=FOCAL_LENGTH_PX, fy=FOCAL_LENGTH_PX, cx=(IMAGE_SIZE[0] - 1) / 2,
                                        cy=(IMAGE_SIZE[1] - 1) / 2, k1=K1),
            extrinsics=shifted, world_position=shifted.world_position, world_orientation=shifted.world_orientation))
    result = CalibrationResult(
        cameras=cameras, board=BOARD, reprojection_error_px=0.1, initial_cost=0.0, final_cost=0.1, n_iterations=0,
        time_seconds=1.0, n_observations_used=100, n_observations_rejected=0)
    result.save_toml(path)
    return result


@pytest.fixture
def calibrations_folder(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    folder = tmp_path / "calibrations"
    folder.mkdir()
    monkeypatch.setattr(calibration_paths, "get_calibrations_folder_path", lambda: folder)
    return folder


def tracker_of(path: Path) -> CalibrationStateTracker:
    tracker = CalibrationStateTracker.create_and_try_load(calibration_toml_path=path)
    tracker.bind_live_cameras(live_camera_indices={name: i for i, name in enumerate(CAMERA_IDS)})
    return tracker


def heights(result: CalibrationResult) -> list[float]:
    return [float(camera.world_position[2]) for camera in result.cameras]


def test_the_calibration_in_use_stands_on_it_at_once_and_after_a_restart(tmp_path: Path, calibrations_folder: Path) -> None:
    path = tmp_path / "walk_camera_calibration.toml"
    np.testing.assert_allclose(heights(saved_calibration(path)), CAMERA_HEIGHT_MM - ELSEWHERE_MM[2], atol=1e-6)
    tracker = tracker_of(path)
    tracker.set_reference_transform(reference_transform=ReferenceTransform.model_validate(
        {"matrix": [1, 0, 0, 500, 0, 1, 0, 0, 0, 0, 1, 90, 0, 0, 0, 1]}))
    tracker.bind_live_cameras(live_camera_indices={name: i for i, name in enumerate(CAMERA_IDS)})

    loaded = tracker.stand_on(board_on_ground=on_the_ground(), board=BOARD)

    for result in (loaded, tracker.calibration, CalibrationResult.load_toml(path)):
        np.testing.assert_allclose(heights(result), CAMERA_HEIGHT_MM, atol=3)
        assert np.abs(np.mean([camera.world_position[:2] for camera in result.cameras], axis=0)).max() < 3
    assert loaded.path == path and loaded.metadata.aligned and loaded.metadata.alignment_method == "charuco"
    assert not tracker.set_reference_transform(reference_transform=None), "the manual offset ended with it"


def test_its_own_change_of_the_file_is_no_news(tmp_path: Path, calibrations_folder: Path) -> None:
    path = tmp_path / "walk_camera_calibration.toml"
    saved_calibration(path)
    on_ground = on_the_ground()
    for _ in range(12):  # one time in four, a file time in ms does not turn back into the same number of seconds
        tracker = tracker_of(path)
        tracker.stand_on(board_on_ground=on_ground, board=BOARD)
        assert not tracker.check_for_update()


def test_the_copies_the_next_start_reads_move_along(tmp_path: Path, calibrations_folder: Path) -> None:
    path = tmp_path / "walk_camera_calibration.toml"
    saved_calibration(path)
    latest = calibrations_folder / "last_successful_camera_calibration.toml"
    latest.write_bytes(path.read_bytes())
    another = calibrations_folder / "another_camera_calibration.toml"
    another.write_bytes(path.read_bytes().replace(b"left", b"lost"))
    before = another.read_bytes()
    tracker_of(path).stand_on(board_on_ground=on_the_ground(), board=BOARD)
    assert latest.read_bytes() == path.read_bytes() and another.read_bytes() == before
    # Once another calibration was the last successful one, it stays that.
    latest.write_bytes(before)
    tracker_of(path).stand_on(board_on_ground=on_the_ground(), board=BOARD)
    assert latest.read_bytes() == before


def test_a_copy_that_another_program_holds_open_does_not_undo_the_edit(
    tmp_path: Path, calibrations_folder: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    path = tmp_path / "walk_camera_calibration.toml"
    saved_calibration(path)
    latest = calibrations_folder / "last_successful_camera_calibration.toml"
    latest.write_bytes(path.read_bytes())
    before, replace = path.read_bytes(), os.replace

    def replace_unless_held(source: Path, target: Path) -> None:
        if target == latest:
            raise PermissionError("held open")
        replace(source, target)

    monkeypatch.setattr(calibration_update.os, "replace", replace_unless_held)
    tracker = tracker_of(path)
    tracker.stand_on(board_on_ground=on_the_ground(), board=BOARD)
    np.testing.assert_allclose(heights(tracker.calibration), CAMERA_HEIGHT_MM, atol=3)
    assert path.read_bytes() != before and latest.read_bytes() == before
    assert list(calibrations_folder.iterdir()) == [latest] and "held open" in caplog.text


def test_a_calibration_that_does_not_fit_the_board_stays_where_it_is(tmp_path: Path, calibrations_folder: Path) -> None:
    path = tmp_path / "walk_camera_calibration.toml"
    saved_calibration(path)
    before, tracker = path.read_bytes(), tracker_of(path)
    bumped = ON_THE_GROUND.copy()
    bumped[2] += [0.0, 90.0]
    with pytest.raises(ValueError, match="does not fit"):
        tracker.stand_on(board_on_ground=see(BoardNow(), bumped).on_ground(board=BOARD), board=BOARD)
    assert path.read_bytes() == before and tracker.is_applicable()
