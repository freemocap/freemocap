"""The solver must fit the whole recording, and the error it reports must be the whole recording's."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path

import cv2
import numpy as np
import pytest
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellytracker.core.data_primitives.observation import Observation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition
from skellytracker.core.tracker.tracker_state import TrackerState

from freemocap.core.pipeline.posthoc.video_group_helper import VideoGroupHelper, VideoMetadata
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
        use_charuco_as_groundplane=False,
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
