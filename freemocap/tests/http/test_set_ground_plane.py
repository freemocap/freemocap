"""One request makes the board, where the cameras see it, the ground plane."""

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from freemocap.api.http.calibration import calibration_router as calibration_api
from freemocap.core.pipeline.realtime.realtime_pipeline import RealtimePipeline
from freemocap.core.pipeline.realtime.realtime_pipeline_config import RealtimePipelineConfig
from freemocap.core.recording.recording_access import RecordingAccess
from freemocap.core.tasks.calibration.shared.board_on_ground import BoardOnGround
from freemocap.core.tasks.calibration.shared.loaded_calibration import LoadedCalibration
from freemocap.pubsub.pubsub_topics import GroundPlaneSetMessage
from freemocap.system.recording_structure.recording_structure import RecordingStructure
from freemocap.tests.calibration.test_calibration_state_latch import build_loaded_tracker

SEEN = BoardOnGround(squares_x=5, squares_y=3, corners_px={"left": ((1.0, 2.0),), "right": ((3.0, 4.0),)})


@pytest.fixture
def calibration(tmp_path: Path) -> LoadedCalibration:
    path = tmp_path / "walk" / "walk_camera_calibration.toml"
    path.parent.mkdir()
    build_loaded_tracker().calibration.save_toml(path=path)
    return LoadedCalibration.from_path(path)


@pytest.fixture
def live(calibration: LoadedCalibration) -> Mock:
    config = RealtimePipelineConfig()
    config.aggregator_config.calibration_toml_path = str(calibration.path)
    return Mock(spec=RealtimePipeline, alive=True, config=config, set_ground_plane=AsyncMock(
        return_value=GroundPlaneSetMessage(board_on_ground=SEEN, calibration=calibration)))


@pytest.fixture
def client(live: Mock, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    pipelines = {"old": Mock(spec=RealtimePipeline, alive=False), "live": live}
    monkeypatch.setattr(calibration_api, "get_freemocap_app", lambda: SimpleNamespace(
        realtime_pipeline_manager=SimpleNamespace(pipelines=pipelines),
        posthoc_pipeline_manager=SimpleNamespace(only_annotates_videos=lambda *, task_id: task_id == "annotating")))
    api = FastAPI()
    api.state.recording_access = RecordingAccess()
    api.include_router(calibration_api.calibration_router)
    return TestClient(api)


def test_the_answer_has_the_cameras_that_saw_the_board_and_the_calibration_that_stands_on_it(
    client: TestClient, live: Mock, calibration: LoadedCalibration,
) -> None:
    answer = client.post("/calibration/ground-plane")
    assert answer.status_code == 200, answer.text
    assert answer.json()["camera_ids"] == ["left", "right"]
    assert answer.json()["calibration"]["path"] == str(calibration.path)
    live.set_ground_plane.assert_awaited_once_with()


def test_without_a_calibration_that_fits_it_is_kept_for_the_next_one(client: TestClient, live: Mock) -> None:
    live.set_ground_plane.return_value = GroundPlaneSetMessage(board_on_ground=SEEN, kept_calibration="It does not fit.")
    assert client.post("/calibration/ground-plane").json() == {
        "camera_ids": ["left", "right"], "calibration": None, "kept_calibration": "It does not fit."}


def test_what_went_wrong_is_in_the_answer(client: TestClient, live: Mock) -> None:
    live.set_ground_plane.side_effect = ValueError("Fewer than two cameras see the board.")
    answer = client.post("/calibration/ground-plane")
    assert (answer.status_code, answer.json()["detail"]) == (409, "Fewer than two cameras see the board.")
    live.alive = False
    assert client.post("/calibration/ground-plane").status_code == 409


@pytest.mark.parametrize(("job", "expected"), [("annotating", 200), ("solving", 409)])
def test_a_job_that_still_needs_the_calibration_file_goes_first(
    client: TestClient, calibration: LoadedCalibration, job: str, expected: int,
) -> None:
    folder = calibration.path.parent
    client.app.state.recording_access.reserve(
        recording=RecordingStructure(base_directory=folder.parent, recording_name=folder.name), task_id=job)
    answer = client.post("/calibration/ground-plane")
    assert answer.status_code == expected
    if expected == 409:
        assert answer.json()["detail"]["message"] == "The recording with this calibration is being processed."
