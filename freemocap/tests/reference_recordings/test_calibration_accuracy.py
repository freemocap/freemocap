"""The solver must fit the whole recording, and the error it reports must be the whole recording's."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np
import pytest
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellytracker.core.data_primitives.observation import Observation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition
from skellytracker.core.tracker.tracker_state import TrackerState

from freemocap.core.pipeline.posthoc.video_group_helper import VideoGroupHelper, VideoMetadata
from freemocap.core.tasks.calibration.anipose_calibration.helpers import bundle_adjust
from freemocap.core.tasks.calibration.anipose_calibration.run_anipose_calibration import run_anipose_calibration
from freemocap.core.tasks.calibration.shared.calibration_result import CalibrationResult
from freemocap.core.tasks.triangulation.helpers.triangulation_config import TriangulationConfig
from freemocap.core.tasks.triangulation.triangulator import Triangulator
from freemocap.core.tracking.tracker_factory import build_charuco_tracker
from freemocap.tests.reference_paths import recordings_root
from freemocap.tools.datasets.catalog import SAMPLE_DATA, acquire_recording, synchronized_video_directory

BOARD = CharucoBoardDefinition(squares_x=7, squares_y=5, square_length_mm=58.0)
BOARD_FRAMES = 340  # The board is visible in frames 34 to 336; body movement follows.
MINIMUM_POSE_CORNERS = 6  # Fewer corners in one camera give no board pose, and the solver skips that view.
Frames = list[dict[str, Observation]]

pytestmark = [pytest.mark.e2e, pytest.mark.slow]


def detect_board(video_path: Path) -> list[Observation]:
    tracker, _ = build_charuco_tracker(BOARD)
    state, video, observations = TrackerState(), cv2.VideoCapture(str(video_path)), []
    for number in range(BOARD_FRAMES):
        read, image = video.read()
        assert read, f"{video_path.name} ends at frame {number}"
        observation, state = tracker.process_image(image, number, state)
        observations.append(observation)
    video.release()
    tracker.close()
    return observations


def corner_pixels(frames: Frames) -> np.ndarray:
    """(cameras, frames, corners, 2) in px, NaN where a camera did not see the corner."""
    pixels = np.full((len(frames[0]), len(frames), BOARD.n_corners, 2), np.nan)
    for f, frame in enumerate(frames):
        for c, observation in enumerate(frame.values()):
            keypoints = observation.stages["charuco"].keypoints
            rows = [keypoints.index_of(f"CharucoCorner-{corner}") for corner in range(BOARD.n_corners)]
            pixels[c, f] = np.where(keypoints.visibility[rows, None] > 0, keypoints.xyz[rows, :2], np.nan)
    pixels[np.isfinite(pixels[..., 0]).sum(axis=2) < MINIMUM_POSE_CORNERS] = np.nan
    return pixels


def errors_px(calibration: CalibrationResult, pixels: np.ndarray) -> np.ndarray:
    """(cameras, corners) distance from each detected corner to the one triangulated from every camera that saw it."""
    corners = pixels.reshape(len(pixels), -1, 2)
    shared = corners[:, np.isfinite(corners[..., 0]).sum(axis=0) >= 2]
    return Triangulator(cameras=calibration.cameras).triangulate(
        data2d=shared, config=TriangulationConfig(use_outlier_rejection=False),
    ).reprojection_error


@pytest.fixture(scope="module")
def recording() -> tuple[Frames, dict[str, VideoMetadata]]:
    folder = synchronized_video_directory(acquire_recording(SAMPLE_DATA, recordings_root=recordings_root()))
    group = VideoGroupHelper.from_video_folder_path(folder)
    metadata, paths = group.video_metadata_by_id, [video.video_path for video in group.videos.values()]
    group.close()
    with ThreadPoolExecutor(len(paths)) as pool:
        per_camera = list(pool.map(detect_board, paths))
    return [dict(zip(metadata, frame, strict=True)) for frame in zip(*per_camera, strict=True)], metadata


@pytest.fixture(scope="module")
def frames_ending_with_a_still_board(recording) -> Frames:
    """The recording, then one second in which the board lies still in view of all three cameras."""
    frames, _ = recording
    seen_by_all = np.isfinite(corner_pixels(frames)[..., 0]).all(axis=0).sum(axis=1)
    still = frames[int(seen_by_all.argmax())]
    return frames + [
        {camera: replace(observation, frame_number=BOARD_FRAMES + repeat) for camera, observation in still.items()}
        for repeat in range(30)
    ]


def calibrate(frames: Frames, metadata: dict[str, VideoMetadata], folder: Path) -> CalibrationResult:
    np.random.seed(0)
    result, _ = run_anipose_calibration(
        charuco_observations_by_frame=frames, board=BOARD, video_metadata=metadata,
        recording_info=RecordingInfo(recording_name="accuracy", recording_directory=str(folder)),
        # Triangulation shifts by thousandths of a pixel with the origin, so leave the cameras where their error was measured.
        use_charuco_as_groundplane=False, pin_camera_0_to_origin=False,
    )
    return result


def test_the_recording_itself_calibrates_every_camera(recording, tmp_path) -> None:
    frames, metadata = recording
    errors = errors_px(calibrate(frames, metadata, tmp_path), corner_pixels(frames))
    assert np.nanmedian(errors, axis=1).max() < 1.0


@pytest.fixture(scope="module")
def solved_with_still_board(recording, frames_ending_with_a_still_board, tmp_path_factory) -> CalibrationResult:
    return calibrate(frames_ending_with_a_still_board, recording[1], tmp_path_factory.mktemp("still"))


def test_holding_the_board_still_does_not_spoil_the_cameras(recording, solved_with_still_board) -> None:
    errors = errors_px(solved_with_still_board, corner_pixels(recording[0]))
    assert np.nanmedian(errors, axis=1).max() < 1.0


def test_reported_error_is_the_error_of_every_corner(
        recording, frames_ending_with_a_still_board, solved_with_still_board,
) -> None:
    errors = errors_px(solved_with_still_board, corner_pixels(frames_ending_with_a_still_board))
    assert solved_with_still_board.reprojection_error_px == pytest.approx(np.nanmedian(errors), abs=1e-3)
    saved = solved_with_still_board.camera_reprojection_errors
    assert [camera.camera_id for camera in saved] == list(recording[1])
    assert [camera.corners for camera in saved] == np.isfinite(errors).sum(axis=1).tolist()
    assert [camera.median_px for camera in saved] == pytest.approx(np.nanmedian(errors, axis=1), abs=1e-3)
    assert [camera.p90_px for camera in saved] == pytest.approx(np.nanpercentile(errors, 90, axis=1), abs=1e-3)


def test_shared_views_are_saved_for_each_camera_and_each_pair(recording, solved_with_still_board,
                                                             frames_ending_with_a_still_board) -> None:
    sees_board = np.isfinite(corner_pixels(frames_ending_with_a_still_board)[..., 0]).any(axis=2)
    per_camera = (sees_board & (sees_board.sum(axis=0) >= 2)).sum(axis=1)
    ids = list(recording[1])
    assert {views.camera_id: views.frames for views in solved_with_still_board.camera_shared_views} == dict(
        zip(ids, per_camera.tolist(), strict=True))
    assert {views.camera_ids: views.frames for views in solved_with_still_board.camera_pair_shared_views} == {
        (ids[a], ids[b]): int((sees_board[a] & sees_board[b]).sum()) for a, b in ((0, 1), (0, 2), (1, 2))
    }


def test_observation_counts_are_corners_not_frames(recording, tmp_path, monkeypatch) -> None:
    frames, metadata = recording
    draws, draw = [], bundle_adjust.resample_points

    def recorded_draw(*args, **kwargs):
        draws.append(draw(*args, **kwargs))
        return draws[-1]

    monkeypatch.setattr(bundle_adjust, "resample_points", recorded_draw)
    with patch.object(bundle_adjust, "bundle_adjust", wraps=bundle_adjust.bundle_adjust) as solve:
        result = calibrate(frames, metadata, tmp_path)
    solved, drawn = solve.call_args.args[1], draws[-1][0]
    assert result.n_observations_used == np.isfinite(solved[..., 0]).sum()
    assert result.n_observations_used + result.n_observations_rejected == np.isfinite(drawn[..., 0]).sum()
