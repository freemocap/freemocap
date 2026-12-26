import pickle
import tempfile
import unittest
from pathlib import Path

from skellytracker.core import DetectionStageConfig, TrackerConfig
from skellytracker.core.data_primitives.observation import Observation, StageObservation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition, CharucoDetectorConfig
from skellytracker.core.detectors.keypoint_detectors.rtmpose import RTMPoseDetectorConfig

from freemocap.core.pipeline.posthoc.video_node import CACHE_FILENAME, _load_cache_by_connection_frame


class BoardCacheScopeTests(unittest.TestCase):
    def test_board_cache_cannot_bypass_body_processing(self) -> None:
        board = CharucoBoardDefinition.create_letter_size_5x3()
        board_stage = DetectionStageConfig(name="charuco", keypoint_detectors=[CharucoDetectorConfig(board=board)])
        body_stage = DetectionStageConfig(name="body", keypoint_detectors=[RTMPoseDetectorConfig()])
        configurations = (
            TrackerConfig(stages=[body_stage, board_stage]),
            TrackerConfig(stages=[board_stage.model_copy(update={"children": [body_stage]})]),
            TrackerConfig(stages=[DetectionStageConfig(
                name="charuco", keypoint_detectors=[CharucoDetectorConfig(board=board), RTMPoseDetectorConfig()],
            )]),
        )
        cached = Observation(frame_number=0, image_size=(24, 32), stages={"charuco": StageObservation(name="charuco")})
        with tempfile.TemporaryDirectory() as directory:
            recording_path = Path(directory)
            cache_path = recording_path / "output_data" / CACHE_FILENAME
            cache_path.parent.mkdir()
            cache_path.write_bytes(pickle.dumps({"board_definition": board, "observations": {"camera": {0: cached}}}))
            for config in configurations:
                with self.subTest(config=config):
                    cache = _load_cache_by_connection_frame(
                        recording_path=recording_path, camera_id="camera", detector_config=config,
                    )
                    self.assertIsNone(cache)

    def test_board_only_cache_requires_matching_stage_structure(self) -> None:
        board = CharucoBoardDefinition.create_letter_size_5x3()
        config = TrackerConfig(stages=[DetectionStageConfig(
            name="charuco", keypoint_detectors=[CharucoDetectorConfig(board=board)],
        )])
        for stage_name in ("charuco", "another_board"):
            with self.subTest(stage_name=stage_name), tempfile.TemporaryDirectory() as directory:
                recording_path = Path(directory)
                cache_path = recording_path / "output_data" / CACHE_FILENAME
                cache_path.parent.mkdir()
                observation = Observation(frame_number=10, image_size=(24, 32), stages={
                    stage_name: StageObservation(name=stage_name),
                })
                cache_path.write_bytes(pickle.dumps({
                    "board_definition": board, "observations": {"camera": {10: observation}},
                }))
                cache = _load_cache_by_connection_frame(
                    recording_path=recording_path, camera_id="camera", detector_config=config,
                )
                if stage_name == "charuco":
                    self.assertEqual(cache, {10: observation})
                else:
                    self.assertIsNone(cache)
