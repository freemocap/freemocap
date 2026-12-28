"""Whether the loaded calibration still fits what live tracking sees."""

from collections.abc import Mapping, Sequence
from dataclasses import replace
from pathlib import Path

import cv2
import numpy as np
import pytest
from skellytracker.core.data_primitives.bounding_box import BoundingBox
from skellytracker.core.data_primitives.keypoints import Keypoints
from skellytracker.core.data_primitives.observation import Observation, StageObservation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.reconstruction.reference_transform import ReferenceTransform
from freemocap.core.tasks.calibration.live_check import live_check
from freemocap.core.tasks.calibration.live_check.live_check import LiveCalibrationCheck, measure
from freemocap.core.tasks.calibration.shared.calibration_result import CalibrationResult
from freemocap.core.tasks.calibration.shared.calibration_state import CalibrationStateTracker
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.tests.calibration.simulated_rig import IMAGE_SIZE
from freemocap.tests.calibration.test_camera_turns import cameras_around, seen_by, turned

BODY = tuple(f"body point {index}" for index in range(20))
CORNERS = tuple(f"CharucoCorner-{index}" for index in range(20))


def observation(pixels: np.ndarray, *, stage: str = "body", names: tuple[str, ...] = BODY, sure: float = 0.9) -> Observation:
    seen = np.isfinite(pixels[:, 0])
    return Observation(frame_number=0, image_size=IMAGE_SIZE[::-1], stages={stage: StageObservation(
        name=stage, keypoints=Keypoints(
            names=names, xyz=np.column_stack([pixels, np.where(seen, 0.0, np.nan)]), visibility=np.where(seen, sure, 0.0)),
    )})


Frame = Mapping[str, tuple[Observation, ...]]


def frames_of(cameras: Sequence[CameraModel], pixels: np.ndarray, **kwargs: object) -> list[Frame]:
    return [{camera.id: (observation(pixels[index, frame], **kwargs),) for index, camera in enumerate(cameras)}
            for frame in range(pixels.shape[1])]


def both(first: Sequence[Frame], second: Sequence[Frame]) -> list[Frame]:
    return [{camera_id: frame[camera_id] + other[camera_id] for camera_id in frame}
            for frame, other in zip(first, second, strict=True)]


def by_id(cameras: Sequence[CameraModel]) -> dict[str, CameraModel]:
    return {camera.id: camera for camera in cameras}


def one_turned(cameras: Sequence[CameraModel], which: int, **degrees: float) -> list[CameraModel]:
    return [turned(camera, **degrees) if index == which else camera for index, camera in enumerate(cameras)]


# ---- one measurement ----

def test_a_calibration_that_fits_is_not_called_high() -> None:
    cameras = cameras_around(3)
    found = measure(cameras=by_id(cameras), frames=frames_of(cameras, seen_by(cameras)), minimum_visibility=0.5)
    assert not found.is_high and found.nudges == ()
    assert 1.0 < found.reprojection_error_px < 2.5
    assert found.camera_ids == ("camera 0", "camera 1", "camera 2")


def test_a_misaligned_camera_flags_high_error_without_guessing_nudges() -> None:
    cameras = cameras_around(4)
    found = measure(cameras=by_id(cameras), minimum_visibility=0.5,
                    frames=frames_of(cameras, seen_by(one_turned(cameras, 2, right=-3.0, up=1.5))))
    assert found is not None
    assert found.is_high and found.nudges == ()
    assert found.reprojection_error_px >= 15.0


def test_custom_high_error_cutoff_controls_flag() -> None:
    cameras = cameras_around(4)
    frames = frames_of(cameras, seen_by(one_turned(cameras, 2, right=-1.5, up=0.8)))
    low_cutoff = measure(cameras=by_id(cameras), frames=frames, minimum_visibility=0.5, high_error_px=5.0)
    high_cutoff = measure(cameras=by_id(cameras), frames=frames, minimum_visibility=0.5, high_error_px=50.0)
    assert low_cutoff is not None and high_cutoff is not None
    assert low_cutoff.reprojection_error_px == pytest.approx(high_cutoff.reprojection_error_px)
    assert low_cutoff.is_high and not high_cutoff.is_high
    assert low_cutoff.nudges == () and high_cutoff.nudges == ()


def test_two_cameras_flag_only_above_the_cutoff() -> None:
    cameras = cameras_around(12)[:2]
    for degrees, is_high in ((0.0, False), (1.0, False), (5.0, True)):
        found = measure(cameras=by_id(cameras), minimum_visibility=0.5,
                        frames=frames_of(cameras, seen_by(one_turned(cameras, 1, up=degrees))))
        assert found is not None
        assert found.is_high is is_high and found.nudges == ()


def test_two_cameras_show_a_smaller_error_on_a_board() -> None:
    cameras = cameras_around(12)[:2]
    fit = measure(cameras=by_id(cameras), minimum_visibility=0.5, high_error_px=3.0,
                  frames=frames_of(cameras, seen_by(cameras, noise_px=0.2), stage="charuco", names=CORNERS))
    bumped = measure(cameras=by_id(cameras), minimum_visibility=0.5, high_error_px=3.0,
                     frames=frames_of(cameras, seen_by(one_turned(cameras, 1, up=1.0), noise_px=0.2),
                                      stage="charuco", names=CORNERS))
    assert fit is not None and bumped is not None
    assert not fit.is_high and bumped.is_high and fit.nudges == () and bumped.nudges == ()


def test_a_few_pixels_are_not_called_high() -> None:
    """A few pixels of tracking noise stay below the default cutoff."""
    cameras = cameras_around(3)
    found = measure(cameras=by_id(cameras), minimum_visibility=0.5,
                    frames=frames_of(cameras, seen_by(one_turned(cameras, 0, clockwise=3.0), noise_px=0.1)))
    assert found is not None
    assert 2.0 < found.reprojection_error_px < 5.0 and not found.is_high and found.nudges == ()


def test_when_no_single_turn_explains_the_error_there_is_no_nudge() -> None:
    cameras = cameras_around(3)
    now = [turned(cameras[0], right=9.0), turned(cameras[1], up=-7.0), turned(cameras[2], right=-8.0, clockwise=15.0)]
    found = measure(cameras=by_id(cameras), frames=frames_of(cameras, seen_by(now)), minimum_visibility=0.5)
    assert found.is_high and found.nudges == ()


def test_the_board_is_measured_instead_of_the_person_when_as_many_cameras_see_it() -> None:
    cameras = cameras_around(3)
    person = frames_of(cameras, seen_by(cameras, noise_px=4.0))
    corners = seen_by(cameras, noise_px=0.2)
    board = frames_of(cameras, corners, stage="charuco", names=CORNERS)
    assert measure(cameras=by_id(cameras), frames=both(person, board), minimum_visibility=0.5).reprojection_error_px < 0.3
    corners[2] = np.nan
    board = frames_of(cameras, corners, stage="charuco", names=CORNERS)
    found = measure(cameras=by_id(cameras), frames=both(person, board), minimum_visibility=0.5)
    assert found.reprojection_error_px > 2 and len(found.camera_ids) == 3


def test_a_board_that_is_carried_past_is_not_measured() -> None:
    """Cameras are some milliseconds apart, so each of them sees it in another place."""
    cameras = cameras_around(3)
    corners = seen_by(cameras, noise_px=0.2) + 60 * np.arange(15)[:, None, None]
    board = frames_of(cameras, corners, stage="charuco", names=CORNERS)
    assert measure(cameras=by_id(cameras), frames=board, minimum_visibility=0.5) is None
    person = frames_of(cameras, seen_by(cameras, noise_px=4.0))
    assert measure(cameras=by_id(cameras), frames=both(person, board), minimum_visibility=0.5).reprojection_error_px > 2


def test_a_face_full_of_points_does_not_outweigh_the_body() -> None:
    """Points in one spot say little about how a camera is turned, and detectors draw a face differently from each side."""
    cameras = cameras_around(3)
    rng = np.random.default_rng(1)
    body = seen_by(cameras)
    face = body[:, :, :1] + rng.normal(0, 8, (3, 1, 100, 2)) + rng.normal(0, 0.5, (3, body.shape[1], 100, 2))
    names = BODY + tuple(f"face {index}" for index in range(100))
    found = measure(cameras=by_id(cameras), minimum_visibility=0.5,
                    frames=frames_of(cameras, np.concatenate([body, face], axis=2), names=names))
    assert not found.is_high


def test_legs_a_detector_makes_up_behind_a_desk_do_not_matter() -> None:
    """A pose detector is just as sure of the legs it cannot see, and puts them somewhere else in every image."""
    cameras = cameras_around(4)
    rng = np.random.default_rng(5)

    def at_a_desk(rig: Sequence[CameraModel]) -> list[Frame]:
        body = seen_by(rig, points=25)
        legs = rng.uniform([200, 400], [1000, 700], (4, 1, 12, 2)) + rng.normal(0, 5, (4, body.shape[1], 12, 2))
        names = tuple(f"body point {index}" for index in range(25)) + tuple(f"leg {index}" for index in range(12))
        return frames_of(rig, np.concatenate([body, legs], axis=2), names=names)

    found = measure(cameras=by_id(cameras), frames=at_a_desk(cameras), minimum_visibility=0.5)
    assert not found.is_high and found.reprojection_error_px < 2.5
    found = measure(cameras=by_id(cameras), frames=at_a_desk(one_turned(cameras, 3, right=4.0)), minimum_visibility=0.5)
    assert found.is_high and found.nudges == ()


def test_a_camera_that_saw_only_points_nobody_agrees_with_is_left_out() -> None:
    cameras = cameras_around(4)
    rng = np.random.default_rng(5)
    body = seen_by(cameras)
    body[3] = np.nan
    legs = rng.uniform([200, 400], [1000, 700], (4, 1, 12, 2)) + rng.normal(0, 5, (4, body.shape[1], 12, 2))
    names = BODY + tuple(f"leg {index}" for index in range(12))
    found = measure(cameras=by_id(cameras), minimum_visibility=0.5,
                    frames=frames_of(cameras, np.concatenate([body, legs], axis=2), names=names))
    assert found.camera_ids == ("camera 0", "camera 1", "camera 2") and not found.is_high


def test_a_camera_that_saw_the_person_only_past_the_reach_of_its_lens_model_is_left_out() -> None:
    cameras = cameras_around(4)
    lens = cameras[1].intrinsics.model_copy(update={"k1": -0.6})
    cameras[1] = cameras[1].model_copy(update={"intrinsics": lens})
    pixels = seen_by(cameras)
    pixels[1] = pixels[1] - pixels[1].mean(axis=(0, 1)) + [1400, 360]
    assert np.isnan(lens.directions(pixels[1].reshape(-1, 2))).all()
    found = measure(cameras=by_id(cameras), frames=frames_of(cameras, pixels), minimum_visibility=0.5)
    assert found.camera_ids == ("camera 0", "camera 2", "camera 3")


@pytest.mark.parametrize("count", [2, 3, 4])
def test_cameras_that_follow_different_people_are_not_measured(count: int) -> None:
    """There is no position of the cameras to each other in which they would see the same person."""
    cameras = cameras_around(count)
    pixels = seen_by(cameras)
    pixels[1] = seen_by(cameras)[1, ::-1, ::-1]
    assert measure(cameras=by_id(cameras), frames=frames_of(cameras, pixels), minimum_visibility=0.5) is None


def test_an_alarm_ends_only_well_below_what_raises_it() -> None:
    cameras = cameras_around(3)
    small_frames = frames_of(cameras, seen_by(one_turned(cameras, 1, right=1.5)))
    none_frames = frames_of(cameras, seen_by(cameras))
    baseline = measure(cameras=by_id(cameras), frames=small_frames, minimum_visibility=0.5)
    assert baseline is not None
    cutoff = baseline.reprojection_error_px * 1.2
    assert not measure(cameras=by_id(cameras), frames=small_frames, minimum_visibility=0.5, high_error_px=cutoff).is_high
    assert measure(cameras=by_id(cameras), frames=small_frames, minimum_visibility=0.5, was_high=True, high_error_px=cutoff).is_high
    assert not measure(cameras=by_id(cameras), frames=none_frames, minimum_visibility=0.5, was_high=True, high_error_px=cutoff).is_high


def test_unsure_points_and_cameras_that_see_too_little_are_left_out() -> None:
    cameras = cameras_around(4)
    pixels = seen_by(cameras)
    pixels[3, 1:] = np.nan
    frames = frames_of(cameras, pixels)
    assert measure(cameras=by_id(cameras), frames=frames, minimum_visibility=0.5).camera_ids == ("camera 0", "camera 1", "camera 2")
    assert measure(cameras=by_id(cameras), frames=frames, minimum_visibility=0.95) is None


def test_a_bumped_camera_that_saw_only_the_first_moments_is_not_outvoted_but_left_out() -> None:
    cameras = cameras_around(4)
    pixels = seen_by(one_turned(cameras, 0, up=3.0))
    pixels[0, 3:] = np.nan
    found = measure(cameras=by_id(cameras), frames=frames_of(cameras, pixels), minimum_visibility=0.5)
    assert found.camera_ids == ("camera 1", "camera 2", "camera 3") and not found.is_high


def test_a_camera_that_shared_its_points_only_with_one_left_out_is_left_out_too() -> None:
    cameras = cameras_around(5)
    pixels = seen_by(cameras, points=30)
    pixels[:2, :, :10] = np.nan
    pixels[2, :, 10:] = np.nan  # shares half of its points with the fourth camera and half with the fifth
    pixels[3, :, 5:] = np.nan
    pixels[4, :, :5] = pixels[4, :, 10:] = np.nan
    frames = frames_of(cameras, pixels, names=tuple(f"body point {index}" for index in range(30)))
    assert measure(cameras=by_id(cameras), frames=frames, minimum_visibility=0.5) is None


def test_two_of_several_cameras_are_not_enough() -> None:
    """A camera that is turned towards or away from the only other one does not raise the error at all."""
    cameras = cameras_around(3)
    pixels = seen_by(cameras)
    pixels[2] = np.nan
    assert measure(cameras=by_id(cameras), frames=frames_of(cameras, pixels), minimum_visibility=0.5) is None
    assert measure(cameras=by_id(cameras[:2]), frames=frames_of(cameras[:2], pixels[:2]), minimum_visibility=0.5) is not None


# ---- while live tracking runs ----

@pytest.fixture
def tracker(tmp_path: Path) -> CalibrationStateTracker:
    return loaded(cameras_around(3), tmp_path / "calibration.toml")


def loaded(cameras: Sequence[CameraModel], path: Path) -> CalibrationStateTracker:
    CalibrationResult(
        cameras=list(cameras), board=CharucoBoardDefinition.create_letter_size_5x3(), reprojection_error_px=0.3,
        initial_cost=0.0, final_cost=0.0, n_iterations=0, time_seconds=0.0, n_observations_used=1, n_observations_rejected=0,
    ).save_toml(path=path)
    tracker = CalibrationStateTracker.create_and_try_load(calibration_toml_path=path)
    tracker.bind_live_cameras(live_camera_indices={camera.id: camera.index for camera in cameras})
    return tracker


class Clock:
    """Plays frames at 30 per second into a check and waits for each measurement, so a test does not depend on speed."""

    def __init__(self, check: LiveCalibrationCheck) -> None:
        self.check, self.now = check, 0.0

    def play(self, frames: Sequence[Frame], *, seconds: float) -> None:
        for index in range(int(seconds * 30)):
            self.check.update(observations=frames[index // 6 % len(frames)] if frames else {},
                              minimum_visibility=0.5, capture_time_s=self.now)
            self.now += 1 / 30
            if self.check._future is not None:
                self.check._future.exception(timeout=10)


@pytest.fixture
def clock(tracker: CalibrationStateTracker):
    check = LiveCalibrationCheck(calibration=tracker)
    yield Clock(check)
    check.close()


def test_the_check_follows_high_error_and_recovery(clock: Clock) -> None:
    cameras = cameras_around(3)
    fits, bumped = frames_of(cameras, seen_by(cameras)), frames_of(cameras, seen_by(one_turned(cameras, 1, right=4.0)))
    assert clock.check.latest is None
    clock.play(fits, seconds=4)
    assert not clock.check.latest.is_high and clock.check.latest.nudges == ()

    clock.play(bumped, seconds=8)
    assert clock.check.latest.is_high and clock.check.latest.nudges == ()

    clock.play(fits, seconds=8)
    assert not clock.check.latest.is_high and clock.check.latest.nudges == ()


@pytest.mark.parametrize("answers", ["high fits", "high nothing high nothing"])
def test_only_two_high_measurements_in_a_row_raise_an_alarm(
    clock: Clock, monkeypatch: pytest.MonkeyPatch, answers: str,
) -> None:
    cameras = cameras_around(3)
    clock.play(frames_of(cameras, seen_by(cameras)), seconds=4)
    real, coming = live_check.measure, answers.split()

    def scripted(**kwargs: object) -> live_check.Measurement | None:
        found = real(**kwargs)
        answer = coming.pop(0) if coming else "fits"
        return None if answer == "nothing" else replace(found, is_high=answer == "high")

    monkeypatch.setattr(live_check, "measure", scripted)
    clock.play(frames_of(cameras, seen_by(cameras)), seconds=6)
    assert not coming and not clock.check.latest.is_high


def test_live_check_respects_configured_high_error_cutoff(tmp_path: Path) -> None:
    cameras = cameras_around(3)
    moderate = frames_of(cameras, seen_by(one_turned(cameras, 1, right=1.5)))
    strict = LiveCalibrationCheck(calibration=loaded(cameras, tmp_path / "strict.toml"), high_error_px=4.0)
    relaxed = LiveCalibrationCheck(calibration=loaded(cameras, tmp_path / "relaxed.toml"), high_error_px=40.0)
    try:
        Clock(strict).play(moderate, seconds=8)
        Clock(relaxed).play(moderate, seconds=8)
        assert strict.latest is not None and relaxed.latest is not None
        assert strict.latest.is_high and not relaxed.latest.is_high
        assert strict.latest.nudges == () and relaxed.latest.nudges == ()
    finally:
        strict.close()
        relaxed.close()


def test_borderline_error_keeps_alarm_via_hysteresis(tmp_path: Path) -> None:
    cameras = cameras_around(3)
    moderate = frames_of(cameras, seen_by(one_turned(cameras, 1, right=1.5)))
    baseline = measure(cameras=by_id(cameras), frames=moderate, minimum_visibility=0.5)
    assert baseline is not None
    check = LiveCalibrationCheck(
        calibration=loaded(cameras, tmp_path / "calibration.toml"),
        high_error_px=baseline.reprojection_error_px * 1.2,
    )
    clock = Clock(check)
    try:
        for degrees, is_high in ((1.5, False), (4.0, True), (1.5, True), (0.0, False)):
            clock.play(frames_of(cameras, seen_by(one_turned(cameras, 1, right=degrees))), seconds=8)
            assert check.latest is not None and check.latest.is_high is is_high
    finally:
        check.close()


def test_two_cameras_raise_an_alarm_too_and_end_it(tmp_path: Path) -> None:
    cameras = cameras_around(12)[:2]
    check = LiveCalibrationCheck(calibration=loaded(cameras, tmp_path / "calibration.toml"))
    clock = Clock(check)
    clock.play(frames_of(cameras, seen_by(cameras)), seconds=4)
    assert check.latest.reprojection_error_px < 2 and not check.latest.is_high
    for degrees, is_high in ((5.0, True), (0.0, False)):
        clock.play(frames_of(cameras, seen_by(one_turned(cameras, 1, up=degrees))), seconds=8)
        assert check.latest.is_high is is_high
    check.close()


def test_a_capture_clock_that_starts_over_does_not_end_the_check(clock: Clock) -> None:
    cameras = cameras_around(3)
    clock.now = 5000.0
    clock.play(frames_of(cameras, seen_by(cameras)), seconds=4)
    clock.now = 0.0
    clock.play(frames_of(cameras, seen_by(one_turned(cameras, 1, up=4.0))), seconds=8)
    assert clock.check.latest.is_high


def test_the_last_word_stays_when_nobody_is_in_view(clock: Clock) -> None:
    cameras = cameras_around(3)
    clock.play(frames_of(cameras, seen_by(cameras)), seconds=4)
    known = clock.check.latest
    clock.play([], seconds=10)
    assert clock.check.latest == known


def test_another_calibration_starts_the_check_over(clock: Clock, tracker: CalibrationStateTracker, tmp_path: Path) -> None:
    cameras = cameras_around(3)
    clock.play(frames_of(cameras, seen_by(cameras)), seconds=4)
    other = loaded(one_turned(cameras, 0, right=5.0), tmp_path / "other.toml")
    tracker.set_source_path(other.calibration_path)
    tracker.bind_live_cameras(live_camera_indices={camera.id: camera.index for camera in cameras})
    clock.play([], seconds=0.1)
    assert clock.check.latest is None
    clock.play(frames_of(cameras, seen_by(cameras)), seconds=8)
    assert clock.check.latest.is_high and clock.check.latest.nudges == ()


def test_another_ground_plane_does_not_start_the_check_over(clock: Clock, tracker: CalibrationStateTracker) -> None:
    """The cameras stand to each other as before."""
    cameras = cameras_around(3)
    clock.play(frames_of(cameras, seen_by(one_turned(cameras, 1, right=4.0))), seconds=8)
    known = clock.check.latest
    moved = np.eye(4)
    moved[:3, :3], moved[:3, 3] = cv2.Rodrigues(np.array([0.1, 0.0, 0.3]))[0], (10.0, 250.0, -40.0)
    assert tracker.set_reference_transform(reference_transform=ReferenceTransform(matrix=tuple(moved.ravel().tolist())))
    tracker.bind_live_cameras(live_camera_indices={camera.id: camera.index for camera in cameras})
    clock.play([], seconds=0.1)
    assert known.is_high and clock.check.latest == known


def test_a_calibration_of_other_cameras_is_not_measured(clock: Clock, tracker: CalibrationStateTracker) -> None:
    cameras = cameras_around(3)
    clock.play(frames_of(cameras, seen_by(cameras)), seconds=4)
    tracker.bind_live_cameras(live_camera_indices={"stranger": 7, "camera 0": 0})
    clock.play(frames_of(cameras, seen_by(cameras)), seconds=4)
    assert clock.check.latest is None


def test_frames_with_two_people_are_skipped(clock: Clock) -> None:
    """Nothing says which person in one video is which in another."""
    cameras = cameras_around(3)
    frames = frames_of(cameras, seen_by(cameras))
    for frame in frames:
        frame["camera 1"][0].stages["body"].bounding_boxes = [BoundingBox(0, 0, 10, 10), BoundingBox(20, 0, 30, 10)]
    clock.play(frames, seconds=4)
    assert clock.check.latest is None


def test_a_check_that_fails_leaves_live_tracking_alone(
    clock: Clock, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    def broken(**_: object) -> None:
        raise ValueError("no such lens")

    real = live_check.measure
    monkeypatch.setattr(live_check, "measure", broken)
    cameras = cameras_around(3)
    clock.play(frames_of(cameras, seen_by(cameras)), seconds=6)
    assert clock.check.latest is None
    assert sum("calibration check" in record.message.lower() for record in caplog.records) == 1
    monkeypatch.setattr(live_check, "measure", real)
    clock.play(frames_of(cameras, seen_by(cameras)), seconds=4)
    assert clock.check.latest is not None, "one odd moment does not end it"
