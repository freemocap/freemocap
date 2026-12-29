"""Live matching installs one binding through an owned background worker."""

from dataclasses import replace
import re
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.tasks.calibration.camera_matching import live_matching
from freemocap.core.tasks.calibration.camera_matching.live_matching import LiveGeometryMatcher
from freemocap.core.tasks.calibration.camera_matching.matching_evaluation import match_camera_geometry
from freemocap.core.tasks.calibration.camera_matching.matching_models import CameraMatchingConfig, CameraMatchingRequest, CameraMatchingResult
from freemocap.core.tasks.calibration.shared.calibration_camera_binding import CalibrationMatchKind
from freemocap.core.tasks.calibration.shared.calibration_result import CalibrationResult
from freemocap.core.tasks.calibration.shared.calibration_state import CalibrationStateTracker
from freemocap.tests.calibration.test_posthoc_matching import recorded_request

WINDOW_FRAMES = 24


def _save_calibration(path: Path) -> Path:
    CalibrationResult(
        cameras=list(recorded_request().cameras), board=CharucoBoardDefinition.create_letter_size_5x3(),
        reprojection_error_px=0.0, initial_cost=0.0, final_cost=0.0, n_iterations=0,
        time_seconds=0.0, n_observations_used=120, n_observations_rejected=0,
    ).save_toml(path=path)
    return path


class LiveSession:
    """Recorded frames fed as if one arrived per second, and how often their geometry was evaluated."""

    def __init__(self, *, calibration_path: Path) -> None:
        self.request = recorded_request()
        self.calibration = CalibrationStateTracker.create_and_try_load(calibration_toml_path=calibration_path)
        self.matcher = LiveGeometryMatcher(
            calibration=self.calibration, camera_indices={source: index for index, source in enumerate(self.request.videos)})
        self.evaluations = 0
        self.fed_frames = 0

    def evaluate(self, *, request: CameraMatchingRequest) -> CameraMatchingResult:
        self.evaluations += 1
        return match_camera_geometry(request=request)

    def feed(self, *, frames: int, config: CameraMatchingConfig) -> None:
        for _ in range(frames):
            self.matcher.update(observations=self.request.frames[self.fed_frames % len(self.request.frames)],
                                config=config, elapsed_seconds=float(self.fed_frames))
            self.fed_frames += 1
            time.sleep(0.001)  # Lets the worker thread start what was handed to it.

    def wait_for_match(self) -> None:
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            self.matcher.update(observations={}, config=self.request.config, elapsed_seconds=float(self.fed_frames))
            if self.calibration.binding is not None and self.calibration.binding.kind is CalibrationMatchKind.GEOMETRY:
                return
            time.sleep(0.01)
        raise AssertionError("The cameras were never matched")


@pytest.fixture
def session(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[LiveSession]:
    live = LiveSession(calibration_path=_save_calibration(tmp_path / "calibration.toml"))
    monkeypatch.setattr(live_matching, "match_camera_geometry", live.evaluate)
    try:
        yield live
    finally:
        live.matcher.close()


def test_matched_cameras_are_not_matched_again_until_another_calibration_loads(session: LiveSession, tmp_path: Path) -> None:
    session.feed(frames=WINDOW_FRAMES, config=session.request.config)
    session.wait_for_match()
    session.feed(frames=3 * WINDOW_FRAMES, config=session.request.config)
    assert session.evaluations == 1

    assert session.calibration.set_source_path(_save_calibration(tmp_path / "another.toml"))
    session.feed(frames=WINDOW_FRAMES, config=session.request.config)
    session.wait_for_match()
    assert session.evaluations == 2


def _logged(caplog: pytest.LogCaptureFixture, start: str) -> list[str]:
    return [record.getMessage() for record in caplog.records
            if record.name == live_matching.__name__ and record.getMessage().startswith(start)]


def test_matching_that_has_seen_too_little_keeps_trying_but_says_so_once(
    session: LiveSession, caplog: pytest.LogCaptureFixture,
) -> None:
    more_points_than_there_are = CameraMatchingConfig(minimum_points_per_frame=11)
    deadline = time.monotonic() + 10.0
    with caplog.at_level("INFO", logger=live_matching.__name__):
        while session.evaluations < 4 and time.monotonic() < deadline:
            session.feed(frames=1, config=more_points_than_there_are)
    assert session.evaluations == 4
    assert len(_logged(caplog, "Camera matching sample")) == 1
    (message,) = _logged(caplog, "Camera matching result")
    assert "insufficient" in message


def test_match_is_logged_as_a_readable_block(session: LiveSession, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level("INFO", logger=live_matching.__name__):
        session.feed(frames=WINDOW_FRAMES, config=session.request.config)
        session.wait_for_match()
    (message,) = _logged(caplog, "Camera matching result")
    assert "renamed 9.mp4 -> camera 2, other.mov -> camera 0, camera 12.avi -> camera 1" in message
    assert "Search: best cost" in message and "runner-up" in message
    assert "Valid (>=80%)" in message and "Median (<=10.0)" in message and "p90 (<=25.0)" in message
    assert "px)" in message and "ok" in message
    assert not re.search(r"\.\d{4}", message)
    assert max(map(len, message.splitlines())) <= 120


def test_background_matching_installs_source_binding_and_closes(tmp_path: Path) -> None:
    request = recorded_request()
    calibration = CalibrationStateTracker.create_and_try_load(calibration_toml_path=_save_calibration(tmp_path / "calibration.toml"))
    matcher = LiveGeometryMatcher(calibration=calibration, camera_indices={source: index for index, source in enumerate(request.videos)})
    try:
        for index in range(24):
            matcher.update(observations=request.frames[index % len(request.frames)], config=request.config, elapsed_seconds=float(index))
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            matcher.update(observations={}, config=request.config, elapsed_seconds=24.0)
            if calibration.binding is not None and calibration.binding.kind is CalibrationMatchKind.GEOMETRY:
                break
            time.sleep(0.01)
        assert calibration.is_applicable()
        assert calibration.binding is not None and calibration.binding.kind is CalibrationMatchKind.GEOMETRY
        assert tuple(camera.id for camera in calibration.binding.by_live_id.values()) == ("camera 2", "camera 0", "camera 1")
    finally:
        matcher.close()


def test_dimension_change_mid_window_resets_and_matches_without_crashing(session: LiveSession) -> None:
    rotated_source = next(iter(session.request.videos))
    for index in range(6):
        frame = dict(session.request.frames[index % len(session.request.frames)])
        obs = frame[rotated_source]
        # Swap (height, width) to simulate a 90-degree camera rotation before switching back.
        frame[rotated_source] = replace(obs, image_size=(obs.image_size[1], obs.image_size[0]))
        session.matcher.update(observations=frame, config=session.request.config, elapsed_seconds=float(session.fed_frames))
        session.fed_frames += 1

    session.feed(frames=WINDOW_FRAMES, config=session.request.config)
    session.wait_for_match()
    assert session.evaluations == 1
    assert session.calibration.binding is not None and session.calibration.binding.kind is CalibrationMatchKind.GEOMETRY


def test_explicit_reset_rearms_matching_after_completion(session: LiveSession) -> None:
    session.feed(frames=WINDOW_FRAMES, config=session.request.config)
    session.wait_for_match()
    assert session.evaluations == 1

    session.matcher.reset()
    session.feed(frames=WINDOW_FRAMES, config=session.request.config)
    session.wait_for_match()
    assert session.evaluations == 2
