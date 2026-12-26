"""The age of a calibration goes by when it was recorded, not by when it was worked out."""

import json
from datetime import datetime
from pathlib import Path

import pytest
from skellycam.core.timestamps.full_timestamp import FullTimestamp

from freemocap.api.http.calibration.calibration_router import CalibrateRecordingRequest


def recorded_at(folder: Path) -> float:
    request = CalibrateRecordingRequest(calibration_recording_directory=str(folder))
    return request.to_recording_info().recording_start_timestamp.unix_timestamp_utc


@pytest.mark.parametrize("file_name", ["walk_info.json", "walk_recording_info.json"])
def test_calibrating_an_older_recording_keeps_the_time_it_was_made(tmp_path: Path, file_name: str) -> None:
    started = FullTimestamp.from_datetime(datetime(2024, 5, 4, 3, 2, 1), perf_counter_ns=0)
    (tmp_path / "charuco_board_info.json").write_text(json.dumps({"squares": 35}), encoding="utf-8")
    (tmp_path / file_name).write_text(json.dumps({"recording_start_timestamp": started.model_dump()}), encoding="utf-8")
    assert recorded_at(tmp_path) == started.unix_timestamp_utc


@pytest.mark.parametrize("content", [None, "{}", '{"recording_start_timestamp": "yesterday"}', "not json", "[]"])
def test_a_recording_that_does_not_say_when_it_was_made_counts_from_now(tmp_path: Path, content: str | None) -> None:
    if content is not None:
        (tmp_path / "walk_info.json").write_text(content, encoding="utf-8")
    assert recorded_at(tmp_path) == pytest.approx(FullTimestamp.now().unix_timestamp_utc, abs=60)
    assert recorded_at(tmp_path / "not there yet") == pytest.approx(FullTimestamp.now().unix_timestamp_utc, abs=60)
