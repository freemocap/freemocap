"""Board detections kept during a calibration recording, and reused by the finished calibration."""

import pickle
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellytracker.core.data_primitives.bounding_box import BoundingBox
from skellytracker.core.data_primitives.keypoints import Keypoints
from skellytracker.core.data_primitives.observation import Observation, StageObservation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.tasks.calibration.live_capture.detection_log import DetectionLog
from freemocap.core.pipeline.posthoc.video_node import CACHE_FILENAME

BOARD = CharucoBoardDefinition.create_test_data_7x5()
NAMES = BOARD.all_point_names


def detection(frame_number: int, *, corners: int) -> Observation:
    """What SkellyTracker returns: float32 pixels from OpenCV in float64 arrays, NaN and zero confidence where unseen."""
    xyz = np.full((len(NAMES), 3), np.nan)
    pixels = np.random.default_rng(frame_number).uniform(0, 700, (corners, 2)).astype(np.float32)
    xyz[:corners] = np.column_stack([pixels, np.zeros(corners)])
    visibility = np.zeros(len(NAMES))
    visibility[:corners] = 1.0
    stage = StageObservation(
        name="charuco", keypoints=Keypoints(names=NAMES, xyz=xyz, visibility=visibility),
        bounding_boxes=[BoundingBox(x1=0.0, y1=0.0, x2=720.0, y2=1280.0, confidence=1.0)], detector_ran=False,
    )
    return Observation(frame_number=frame_number, image_size=(1280, 720), stages={"charuco": stage})


@pytest.fixture
def recording(tmp_path: Path) -> RecordingInfo:
    return RecordingInfo(recording_directory=str(tmp_path), recording_name="rec")


def saved(log: DetectionLog, recording: RecordingInfo) -> dict:
    path = log.save(recording_info=recording)
    assert path == Path(recording.full_recording_path) / "output_data" / CACHE_FILENAME
    return pickle.loads(path.read_bytes())


def test_every_detection_comes_back_exactly_under_its_own_frame_number(recording: RecordingInfo) -> None:
    log = DetectionLog(board=BOARD, camera_ids=("cam0", "cam1"))
    # The live view skips frames, and not the same ones for every camera.
    seen = {"cam0": {10: detection(10, corners=24), 12: detection(12, corners=0), 700: detection(700, corners=5)},
            "cam1": {10: detection(11, corners=7)}}
    for camera_id, frames in seen.items():
        for frame_number, observation in frames.items():
            log.add(camera_id=camera_id, frame_number=frame_number, observation=observation)
    data = saved(log, recording)
    assert {camera: list(frames) for camera, frames in data["observations"].items()} == {"cam0": [10, 12, 700], "cam1": [10]}
    assert data["board_definition"] == BOARD and data["frame_range"] == (10, 700)
    assert data["recording_uuid"] == recording.recording_uuid
    for camera_id, frames in seen.items():
        for frame_number, observation in frames.items():
            kept = data["observations"][camera_id][frame_number]
            assert (kept.frame_number, kept.image_size) == (frame_number, (1280, 720))
            stage, original = kept.stages["charuco"], observation.stages["charuco"]
            assert replace(stage, keypoints=None) == replace(original, keypoints=None)
            assert stage.keypoints.names == NAMES and stage.keypoints.has_name("CharucoCorner-3")
            np.testing.assert_array_equal(stage.keypoints.xyz, original.keypoints.xyz)
            np.testing.assert_array_equal(stage.keypoints.visibility, original.keypoints.visibility)


def test_a_detection_of_another_board_is_not_kept(recording: RecordingInfo) -> None:
    log = DetectionLog(board=CharucoBoardDefinition.create_letter_size_5x3(), camera_ids=("cam0",))
    assert not log.add(camera_id="cam0", frame_number=3, observation=detection(3, corners=24))
    assert saved(log, recording)["observations"] == {"cam0": {}}


def test_a_minute_of_eight_cameras_stays_small(recording: RecordingInfo) -> None:
    log = DetectionLog(board=BOARD, camera_ids=("cam0",))
    observation = detection(1, corners=24)
    for frame_number in range(1800):
        log.add(camera_id="cam0", frame_number=frame_number, observation=observation)
    assert log.bytes_in_memory < 5e6
    assert log.save(recording_info=recording).stat().st_size < 10e6
