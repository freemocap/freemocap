"""Every board detection of a calibration recording, kept as numbers and written for the finished calibration to reuse.

The file is what freemocap.core.pipeline.posthoc.video_node reads: observations by camera and by the frame number of the
camera connection, which is also in the recording's timestamps. A frame the live view skipped is simply not in it.
"""

import logging
import pickle
from dataclasses import replace
from pathlib import Path

import numpy as np
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellycam.core.types.type_overloads import CameraIdString
from skellytracker.core.data_primitives.keypoints import Keypoints
from skellytracker.core.data_primitives.observation import Observation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.tracking.tracker_factory import CHARUCO_STAGE_NAME

logger = logging.getLogger(__name__)

CACHE_FILENAME = "charuco_observations_realtime.pkl"
OUTPUT_DATA_FOLDER = "output_data"


class _CameraDetections:
    """One camera's detections. OpenCV finds corners in float32, so nothing is lost by keeping them that way."""

    def __init__(self, points: int) -> None:
        self.frame_numbers: list[int] = []
        self.pixels = np.empty((256, points, 2), dtype=np.float32)
        self.first: Observation | None = None
        """Gives everything that is the same for all of them: the image size and the detector's image area."""

    def add(self, *, frame_number: int, observation: Observation, keypoints: Keypoints) -> None:
        row = len(self.frame_numbers)
        if row == len(self.pixels):
            self.pixels = np.concatenate([self.pixels, np.empty_like(self.pixels)])
        self.pixels[row] = np.where(keypoints.visibility[:, None] > 0, keypoints.xyz[:, :2], np.nan)
        self.frame_numbers.append(frame_number)
        self.first = self.first or observation


class DetectionLog:
    def __init__(self, *, board: CharucoBoardDefinition, camera_ids: tuple[CameraIdString, ...]) -> None:
        self._board = board
        self._nothing_seen = Keypoints.empty(board.all_point_names)
        self._cameras = {camera_id: _CameraDetections(len(board.all_point_names)) for camera_id in camera_ids}

    @property
    def bytes_in_memory(self) -> int:
        return sum(camera.pixels.nbytes for camera in self._cameras.values())

    def add(self, *, camera_id: CameraIdString, frame_number: int, observation: Observation) -> bool:
        """False for a detection of some other board, as from a camera that has yet to hear which board to look for."""
        stage = observation.stages.get(CHARUCO_STAGE_NAME)
        if stage is None or stage.keypoints is None or stage.keypoints.names != self._nothing_seen.names:
            return False
        self._cameras[camera_id].add(frame_number=frame_number, observation=observation, keypoints=stage.keypoints)
        return True

    def save(self, *, recording_info: RecordingInfo) -> Path:
        observations = {camera_id: self._observations(camera) for camera_id, camera in self._cameras.items()}
        frame_numbers = [number for camera in self._cameras.values() for number in camera.frame_numbers]
        path = Path(recording_info.full_recording_path) / OUTPUT_DATA_FOLDER / CACHE_FILENAME
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("wb") as file:
            pickle.dump({
                "board_definition": self._board,
                "observations": observations,
                "frame_range": (min(frame_numbers), max(frame_numbers)) if frame_numbers else (0, 0),
                "recording_uuid": recording_info.recording_uuid,
            }, file, protocol=pickle.HIGHEST_PROTOCOL)
        logger.info(f"Saved {len(frame_numbers)} live board detections of {len(self._cameras)} cameras to {path}")
        return path

    def _observations(self, camera: _CameraDetections) -> dict[int, Observation]:
        observations: dict[int, Observation] = {}
        for frame_number, pixels in zip(camera.frame_numbers, camera.pixels):
            seen = np.isfinite(pixels[:, 0])
            keypoints = self._nothing_seen
            if seen.any():
                depth = np.where(seen, 0.0, np.nan)
                keypoints = keypoints.with_values(
                    xyz=np.column_stack([pixels.astype(np.float64), depth]), visibility=seen.astype(np.float64),
                )
            stage = replace(camera.first.stages[CHARUCO_STAGE_NAME], keypoints=keypoints)
            observations[frame_number] = replace(
                camera.first, frame_number=frame_number, stages={CHARUCO_STAGE_NAME: stage}, timestamp=None,
            )
        return observations
