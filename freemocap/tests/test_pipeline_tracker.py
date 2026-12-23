"""The settings of a pipeline selection, and the board stage that runs beside a pipeline."""
from types import SimpleNamespace

import pytest
from pydantic import ValidationError
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition
from skellytracker.core.tracker.tracker_presets import human_tracker_config, with_charuco_tracker

from freemocap.core.pipeline.realtime.camera_node_config import CameraNodeConfig
from freemocap.core.tasks.mocap.mocap_task_config import PosthocMocapPipelineConfig
from freemocap.core.tracking.pipeline_tracker import PipelineSelection, PipelineTracker, board_only


def test_only_the_board_stage_runs_beside_a_pipeline():
    person = human_tracker_config(preset="mediapipe")
    assert board_only(person) is None
    board = board_only(with_charuco_tracker(person, CharucoBoardDefinition.create_letter_size_5x3()))
    # The preset's keypoint assembly would add an empty body stage that replaces the person.
    assert [stage.name for stage in board.stages] == ["charuco"] and board.keypoint_assembly is None


def test_the_selected_pipeline_sets_the_detector_type():
    selection = PipelineSelection(pipeline="mediapipe")
    for config in (CameraNodeConfig(tracking_pipeline=selection), PosthocMocapPipelineConfig(trackingPipeline=selection)):
        assert config.detector_type == "mediapipe"
        assert type(config).model_validate(config.model_dump(round_trip=True)) == config
    assert CameraNodeConfig(tracking_pipeline=selection).skeleton_settings != CameraNodeConfig(detector_type="mediapipe").skeleton_settings


def test_a_recording_cannot_use_the_hands_pipeline():
    with pytest.raises(ValidationError, match="realtime tracking only"):
        PosthocMocapPipelineConfig(trackingPipeline=PipelineSelection(pipeline="hands"))


@pytest.mark.parametrize(("chosen", "expected"), [(None, None), ("fp32", "fp32")])
def test_a_chosen_precision_reaches_each_model_and_auto_leaves_the_choice_to_skellytracker(monkeypatch, chosen, expected):
    import skellytracker.core.pipelines as pipelines
    started = []

    def start(config, **_):
        started.append(config)
        return SimpleNamespace(models={})

    monkeypatch.setattr(pipelines, "start_pipeline", start)
    PipelineTracker(selection=PipelineSelection(execution_provider="cpu", precision=chosen), camera_ids=("0",), live=True)
    assert [node.params.precision for node in started[0].nodes if node.type == "onnx_model"] == [expected] * 2
