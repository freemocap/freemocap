from skellycam.core.camera_group.camera_errors import CameraStateConflict
from freemocap.api.http.capture.capture_models import LegacyCaptureStopped
from freemocap.core.recording.recording_access import RecordingBusyError
from freemocap.core.recording.recording_info import saved_recording_start
from freemocap.core.pipeline.posthoc.pipeline_phases import PosthocPipelineType
from freemocap.core.pipeline.realtime.realtime_pipeline_config import RealtimePipelineConfig
from freemocap.pubsub.pubsub_topics import GroundPlaneSetMessage
import json
import logging
from collections.abc import Awaitable, Callable
from copy import deepcopy
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from filelock import Timeout
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, ConfigDict
from skellycam.core.recorders.videos.video_filename import VIDEO_EXTENSIONS
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellycam.core.timestamps.full_timestamp import FullTimestamp

from freemocap.app.freemocap_application import get_freemocap_app
from freemocap.core.tasks.calibration.calibration_task_config import PosthocCalibrationPipelineConfig
from freemocap.core.tasks.calibration.shared.calibration_paths import find_recording_calibration, get_last_successful_calibration_toml_path
from freemocap.core.tasks.calibration.shared.loaded_calibration import LoadedCalibration
from freemocap.core.tasks.calibration.shared.calibration_update import CalibrationUpdateRequest
from freemocap.system.default_paths import FREEMOCAP_TEST_DATA_PATH

logger = logging.getLogger(__name__)

calibration_router = APIRouter(prefix="/calibration", tags=["Calibration tools"])


class CalibrationFileOptions(BaseModel):
    recording_path: str | None


def _load_calibration(path: Path) -> LoadedCalibration:
    try:
        return LoadedCalibration.from_path(path)
    except FileNotFoundError as error:
        raise HTTPException(status_code=404, detail="Calibration file not found") from error
    except (OSError, ValueError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@calibration_router.get("/most-recent")
def most_recent_calibration() -> LoadedCalibration | None:
    path = get_last_successful_calibration_toml_path()
    try:
        return LoadedCalibration.from_path(path)
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@calibration_router.get("/content")
def calibration_content(path: Path) -> LoadedCalibration:
    return _load_calibration(path)


@calibration_router.post("/transform")
async def transform_calibration(request: CalibrationUpdateRequest, http_request: Request) -> LoadedCalibration:
    return await _edit_calibration(
        path=request.path, http_request=http_request, edit=lambda: _save_calibration_transform(request))


async def _edit_calibration(
    *, path: Path, http_request: Request, edit: Callable[[], Awaitable[LoadedCalibration | GroundPlaneSetMessage]],
) -> LoadedCalibration | GroundPlaneSetMessage:
    # A short file-locked write must finish before queued processing can take over.
    # The existing calibration revision check serializes competing edits.
    try:
        with http_request.app.state.recording_access.read(path=path, cancel=lambda: None):
            return await edit()
    except RecordingBusyError as error:
        if get_freemocap_app().posthoc_pipeline_manager.only_annotates_videos(task_id=error.owner.task_id):
            return await edit()
        raise HTTPException(status_code=409, detail={
            'code': 'recording_busy', 'owner': error.owner.model_dump(mode='json'),
            'message': 'The recording with this calibration is being processed.',
        }) from error


def _calibration_in_use(live: RealtimePipelineConfig) -> Path:
    selected = live.aggregator_config.calibration_toml_path
    return Path(selected) if selected is not None else get_last_successful_calibration_toml_path()


class GroundPlaneSet(BaseModel):
    camera_ids: list[str]
    """The cameras that saw the board."""
    calibration: LoadedCalibration | None
    """The calibration in use, which stands on the board now and was saved that way."""
    kept_calibration: str | None
    """Why the calibration in use was left as it is."""


@calibration_router.post("/ground-plane")
async def set_ground_plane(http_request: Request) -> GroundPlaneSet:
    """The board lies on the ground where the cameras see it now. The calibration in use stands on it from here on, and so
    does the next one, unless the cameras are moved or live tracking of the board ends before that."""
    pipelines = [pipeline for pipeline in get_freemocap_app().realtime_pipeline_manager.pipelines.values() if pipeline.alive]
    if not pipelines:
        raise HTTPException(status_code=409, detail="The board is not being tracked.")
    try:
        answer = await _edit_calibration(
            path=_calibration_in_use(pipelines[0].config), http_request=http_request, edit=pipelines[0].set_ground_plane)
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    return GroundPlaneSet(camera_ids=list(answer.board_on_ground.corners_px), calibration=answer.calibration,
                          kept_calibration=answer.kept_calibration)


async def _save_calibration_transform(request: CalibrationUpdateRequest) -> LoadedCalibration:
    pipelines = [
        pipeline
        for pipeline in get_freemocap_app().realtime_pipeline_manager.pipelines.values()
        if pipeline.alive
    ]
    try:
        if len(pipelines) > 1:
            raise ValueError("Saving a transform requires at most one active realtime pipeline.")
        if pipelines:
            pipeline = pipelines[0]
            if (
                _calibration_in_use(pipeline.config).expanduser().resolve()
                != request.path.expanduser().resolve()
            ):
                raise ValueError("The active pipeline is using a different calibration.")
            return await pipeline.save_calibration_transform(request=request)
        return await run_in_threadpool(request.save)
    except FileNotFoundError as error:
        raise HTTPException(status_code=404, detail="Calibration file not found") from error
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except (OSError, Timeout) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@calibration_router.get("/files")
def calibration_file_options(recording_directory: str) -> CalibrationFileOptions:
    try:
        local = find_recording_calibration(recording_folder=Path(recording_directory).expanduser())
    except (NotADirectoryError, ValueError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return CalibrationFileOptions(recording_path=str(local) if local else None)


# ==================== Request/Response Models ====================


class CalibrationConfigRequest(BaseModel):
    config: PosthocCalibrationPipelineConfig


class CalibrationConfigResponse(BaseModel):
    success: bool
    message: str | None = None


def _calibrate_request_schema_extra(schema: dict) -> None:
    schema["examples"] = [CalibrateRecordingRequest.create_test_data_request().model_dump(by_alias=True)]


class CalibrateRecordingRequest(BaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=_calibrate_request_schema_extra,
    )
    calibration_config: PosthocCalibrationPipelineConfig = Field(
        alias="calibrationTaskConfig",
        default_factory=PosthocCalibrationPipelineConfig,
    )
    calibration_recording_directory: str | None = Field(
        alias="calibrationRecordingDirectory",
        description="Optional directory for calibration recording, if None/null use most recent successful recording", )

    def to_recording_info(self) -> RecordingInfo:
        if self.calibration_recording_directory is None:
            raise RuntimeError("CalibrationConfig.calibration_recording_directory not set")
        recording_dir = Path(self.calibration_recording_directory).expanduser()
        return RecordingInfo(
            recording_directory=str(recording_dir.parent),
            recording_name=recording_dir.name,
            mic_device_index=-1,
            recording_start_timestamp=saved_recording_start(recording_dir) or FullTimestamp.now(),
        )

    @classmethod
    def create_test_data_request(cls) -> "CalibrateRecordingRequest":
        config = PosthocCalibrationPipelineConfig()

        config.charuco_board.squares_x = 7
        config.charuco_board.squares_y = 5
        config.charuco_board.square_length_mm = 54
        return cls(calibration_config=config,
                   calibration_recording_directory=FREEMOCAP_TEST_DATA_PATH)


class StopCalibrationRecordingRequest(BaseModel):
    calibration_config: PosthocCalibrationPipelineConfig = Field(alias="calibrationTaskConfig")


class StartCalibrationRecordingResponse(BaseModel):
    success: bool
    message: str | None = None


class CalibrateRecordingResponse(BaseModel):
    success: bool
    message: str | None = None
    results: dict | None = None
    pipeline_id: str | None = None


# ==================== Helpers ====================


def _reject_if_recording_directory_not_empty(recording_info: RecordingInfo) -> None:
    """Refuse to start a NEW calibration recording into a directory that already holds videos.

    Starting a recording in a populated `synchronized_videos/` would mix videos from
    different capture sessions (different camera sets / frame counts), which silently breaks
    the posthoc calibration pipeline. Under normal operation the frontend mints a fresh
    timestamped directory, so this only fires on a regression or a misbehaving client.

    Builds the path manually rather than via `RecordingInfo.videos_folder` /
    `full_recording_path`, because those properties `mkdir(...)` as a side effect and a
    refusal must not create empty directories.
    """
    videos_dir = (
        Path(recording_info.recording_directory).expanduser()
        / recording_info.recording_name
        / "synchronized_videos"
    )
    if not videos_dir.is_dir():
        return
    existing_videos = sorted(
        p for p in videos_dir.iterdir()
        if p.is_file() and p.suffix.lower() in VIDEO_EXTENSIONS
    )
    if existing_videos:
        file_list = ", ".join(p.name for p in existing_videos)
        raise HTTPException(
            status_code=409,
            detail=(
                f"Refusing to start a calibration recording in '{videos_dir.parent}': its "
                f"synchronized_videos/ already contains {len(existing_videos)} video file(s) "
                f"({file_list}). Starting a new recording here would mix videos from different "
                f"sessions. Use a fresh recording directory."
            ),
        )


# ==================== Endpoints ====================


@calibration_router.post("/recording/start", include_in_schema=False, deprecated=True)
async def start_calibration_recording(
        request: CalibrateRecordingRequest,
) -> StartCalibrationRecordingResponse:
    """Start calibration recording with given config."""
    try:
        recording_info = request.to_recording_info()
        _reject_if_recording_directory_not_empty(recording_info)
        logger.info(f"Starting calibration recording: {recording_info}")
        await get_freemocap_app().calibration_recording.start(
            recording_info=recording_info, config=request.calibration_config)
        return StartCalibrationRecordingResponse(success=True, message="Recording started")
    except HTTPException:
        raise
    except CameraStateConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except Exception as e:
        logger.exception(f"Error starting calibration recording: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@calibration_router.post("/recording/stop", include_in_schema=False, deprecated=True)
async def stop_calibration_recording(
        request: StopCalibrationRecordingRequest,
) -> LegacyCaptureStopped:
    """Stop current calibration recording and launch posthoc calibration pipeline."""
    try:
        stopped = await get_freemocap_app().calibration_recording.stop(config=request.calibration_config)
        if stopped is None:
            logger.warning("No active recording to stop")
            return LegacyCaptureStopped()
        logger.info(f"Calibration recording stopped, now calibrating {stopped.recording_info.full_recording_path}")
        return LegacyCaptureStopped.completed(recording_info=stopped.recording_info, pipeline_id=stopped.job_id)
    except RecordingBusyError as error:
        raise HTTPException(status_code=409, detail=error.owner.model_dump(mode='json')) from error
    except CameraStateConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except Exception as e:
        logger.exception(f"Error stopping calibration recording: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@calibration_router.post("/recording/calibrate", include_in_schema=False, deprecated=True)
async def calibrate_recording(request: CalibrateRecordingRequest) -> CalibrateRecordingResponse:
    """Process and calibrate a previously recorded session."""
    app = get_freemocap_app()
    try:

        recording_info = request.to_recording_info()
        pipeline = await app.create_posthoc_calibration_pipeline(
            recording_info=recording_info,
            calibration_config=request.calibration_config,
        )
        logger.info(f"Calibrating recording at: {recording_info.full_recording_path} with calibration config:\n {request.calibration_config.model_dump_json(indent=2)}")
        return CalibrateRecordingResponse(
            success=True,
            message="Calibration pipeline launched",
            results={},
            pipeline_id=pipeline.id,
        )
    except RecordingBusyError as error:
        raise HTTPException(status_code=409, detail=error.owner.model_dump(mode='json')) from error
    except Exception as e:
        logger.exception(f"Error calibrating recording: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@calibration_router.delete("/posthoc/pipelines/{pipeline_id}", include_in_schema=False, deprecated=True)
def cancel_posthoc_pipeline(pipeline_id: str) -> None:
    if not get_freemocap_app().posthoc_pipeline_manager.stop_pipeline(
        pipeline_id=pipeline_id, pipeline_type=PosthocPipelineType.CALIBRATION,
    ):
        raise HTTPException(status_code=404, detail="Pipeline not found in calibration/posthoc")


@calibration_router.delete("/posthoc/pipelines", include_in_schema=False, deprecated=True)
def cancel_posthoc_pipelines() -> None:
    get_freemocap_app().posthoc_pipeline_manager.stop_all_pipelines(pipeline_type=PosthocPipelineType.CALIBRATION)


