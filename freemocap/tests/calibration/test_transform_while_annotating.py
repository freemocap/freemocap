"""A finished calibration can be edited while the videos it was made from are still being annotated."""

import multiprocessing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from skellycam.core.ipc.process_management.worker_registry import WorkerRegistry

from freemocap.api.http.calibration import calibration_router as calibration_api
from freemocap.core.pipeline.inference_service import InferenceService
from freemocap.core.pipeline.posthoc.posthoc_pipeline_manager import PosthocPipelineManager
from freemocap.core.pipeline.posthoc.progress_messages import AggregatorNodeProgressMessage
from freemocap.core.tasks.calibration.shared.calibration_transform import CalibrationTransform, CalibrationTransformType
from freemocap.core.tasks.calibration.shared.calibration_update import CalibrationUpdateRequest
from freemocap.core.tasks.calibration.shared.loaded_calibration import LoadedCalibration
from freemocap.system.recording_structure.recording_structure import RecordingStructure
from freemocap.tests.calibration.test_calibration_state_latch import build_loaded_tracker


@pytest.mark.parametrize(("kind", "phase", "expected"), [
    ("calibration", "running_solver", 409),
    ("calibration", "complete", 200),
    ("mocap", "complete", 409),
])
def test_only_a_calibration_that_is_done_with_its_file_lets_it_be_edited(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kind: str, phase: str, expected: int,
) -> None:
    manager = PosthocPipelineManager(
        inference_service=Mock(spec=InferenceService), global_kill_flag=multiprocessing.Value("b", False),
        worker_registry=Mock(spec=WorkerRegistry))
    recording = RecordingStructure(base_directory=tmp_path, recording_name="walk")
    recording.full_path.mkdir()
    path = recording.full_path / "walk_camera_calibration.toml"
    build_loaded_tracker().calibration.save_toml(path=path)
    manager.registry.register(task_id="job", task_type=kind, recording=recording)
    manager.registry.update(task_id="job", messages=[
        AggregatorNodeProgressMessage(pipeline_id="job", phase=phase, progress_fraction=1.0)])
    manager.access.reserve(recording=recording, task_id="job")
    monkeypatch.setattr(calibration_api, "get_freemocap_app", lambda: SimpleNamespace(
        posthoc_pipeline_manager=manager, realtime_pipeline_manager=SimpleNamespace(pipelines={})))
    api = FastAPI()
    api.state.recording_access = manager.access
    api.include_router(calibration_api.calibration_router)
    moved = CalibrationTransform(operation=CalibrationTransformType.MANUAL, quaternion_wxyz=(1., 0., 0., 0.),
                                 translation_mm=(10., 20., 30.))
    request = CalibrationUpdateRequest(
        path=path, expected_mtime_ms=LoadedCalibration.from_path(path).mtime_ms, transformations=(moved,))
    with TestClient(api) as client:
        response = client.post("/calibration/transform", json=request.model_dump(mode="json"))
    assert response.status_code == expected, response.text
    assert len(LoadedCalibration.from_path(path).metadata.transformation_history) == (expected == 200)
