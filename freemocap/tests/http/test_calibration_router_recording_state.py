"""The two routes that start and stop a calibration recording."""

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from skellycam.core.recorders.videos.recording_info import RecordingInfo

from freemocap.api.http.calibration.calibration_router import calibration_router
from freemocap.app.calibration_recording import StoppedCalibrationRecording

CONFIG = {
    "boardMode": "explicit", "alignmentMethod": "charuco",
    "charucoBoard": {"squares_x": 7, "squares_y": 5, "square_length_mm": 54},
}


@pytest.fixture
def recording() -> Mock:
    return Mock(start=AsyncMock(), stop=AsyncMock())


@pytest.fixture
def client(recording: Mock) -> TestClient:
    app = FastAPI()
    app.include_router(calibration_router)
    with patch("freemocap.api.http.calibration.calibration_router.get_freemocap_app",
               return_value=SimpleNamespace(calibration_recording=recording)):
        yield TestClient(app)


def test_start_passes_the_folder_and_the_settings_on(client: TestClient, recording: Mock, tmp_path: Path) -> None:
    response = client.post("/calibration/recording/start", json={
        "calibrationTaskConfig": CONFIG, "calibrationRecordingDirectory": str(tmp_path / "new")})
    assert response.status_code == 200, response.text
    started = recording.start.await_args.kwargs
    assert started["recording_info"].recording_name == "new"
    assert started["config"].charuco_board.squares_x == 7 and started["config"].use_groundplane


def test_start_refuses_a_folder_that_already_has_videos(client: TestClient, recording: Mock, tmp_path: Path) -> None:
    videos = tmp_path / "old" / "synchronized_videos"
    videos.mkdir(parents=True)
    (videos / "camera.mp4").touch()
    response = client.post("/calibration/recording/start", json={
        "calibrationTaskConfig": CONFIG, "calibrationRecordingDirectory": str(tmp_path / "old")})
    assert response.status_code == 409
    recording.start.assert_not_awaited()


def test_stop_answers_with_the_recording_and_its_job(client: TestClient, recording: Mock, tmp_path: Path) -> None:
    info = RecordingInfo(recording_directory=str(tmp_path), recording_name="new")
    recording.stop.return_value = StoppedCalibrationRecording(recording_info=info, job_id="job")
    response = client.post("/calibration/recording/stop", json={"calibrationTaskConfig": CONFIG})
    assert response.status_code == 200, response.text
    assert response.json()["task_id"] == "job"
    assert Path(response.json()["recording_path"]) == (tmp_path / "new").resolve()
    assert recording.stop.await_args.kwargs["config"].charuco_board.square_length_mm == 54


def test_stop_without_a_recording_answers_without_a_job(client: TestClient, recording: Mock) -> None:
    recording.stop.return_value = None
    response = client.post("/calibration/recording/stop", json={"calibrationTaskConfig": CONFIG})
    assert response.status_code == 200 and response.json()["task_id"] is None
