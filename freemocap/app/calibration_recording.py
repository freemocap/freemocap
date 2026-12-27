"""A calibration recording, from its first video frame to the job that calibrates it."""

import asyncio
import logging
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from skellycam.core.camera_group.camera_errors import CameraStateConflict
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.pipeline.realtime.realtime_pipeline import RealtimePipeline
from freemocap.core.tasks.calibration.calibration_task_config import PosthocCalibrationPipelineConfig
from freemocap.core.tasks.calibration.shared.groundplane_alignment import CalibrationAlignmentMethod
from freemocap.core.tracking.board_selection import CharucoBoardMode

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class ActiveCalibrationRecording:
    recording_info: RecordingInfo
    config: PosthocCalibrationPipelineConfig
    started_at: float


@dataclass(frozen=True, slots=True)
class StoppedCalibrationRecording:
    recording_info: RecordingInfo
    job_id: str


class CalibrationRecording:
    """Whoever stops the recording, a calibration ends as a calibration.

    The live view joins in when there is one. It is never needed: the job detects every frame the live view did not.
    """

    def __init__(self, app: Any) -> None:  # FreemocapApplication, which creates this
        self._app = app
        self._active: ActiveCalibrationRecording | None = None
        self._asked_to_follow: set[str] = set()
        self._lock = asyncio.Lock()
        self.poll_s = 0.5
        self.watching: asyncio.Task | None = None

    def state(self) -> dict[str, Any] | None:
        """What every client is told, so that a window opened halfway shows the same as the one that started it."""
        if self._active is None:
            return None
        recording = self._active.recording_info
        return {
            "kind": "calibration",
            "recording_name": recording.recording_name,
            "recording_path": str(Path(recording.recording_directory) / recording.recording_name),
            "started_at": self._active.started_at,
        }

    async def start(self, *, recording_info: RecordingInfo, config: PosthocCalibrationPipelineConfig) -> None:
        async with self._lock:
            if self._active is not None:
                raise CameraStateConflict("A calibration is already being recorded")
            self._asked_to_follow.clear()
            following = [pipeline for pipeline in self._live_pipelines()
                         if await self._follow(pipeline, recording_info=recording_info, config=config)]
            try:
                await self._app.start_recording_all(recording_info=recording_info)
            except BaseException:
                for pipeline in following:
                    await self._leave(pipeline, recording_info=recording_info, keep_detections=False)
                raise
            self._active = ActiveCalibrationRecording(
                recording_info=recording_info, config=config, started_at=time.time())
            self.watching = asyncio.create_task(self._watch(self._active))

    async def stop(self, *, config: PosthocCalibrationPipelineConfig) -> StoppedCalibrationRecording | None:
        async with self._lock:
            recording_info = await self._stop_cameras()
            if recording_info is None:
                return None
            try:
                board = board_on_ground = None
                for pipeline in self._live_pipelines():
                    board_on_ground = pipeline.board_on_ground or board_on_ground
                    board = await self._leave(pipeline, recording_info=recording_info, keep_detections=True) or board
                if board_on_ground is not None:
                    board_on_ground.save(recording_info=recording_info)
                    config = config.model_copy(update={"alignment_method": CalibrationAlignmentMethod.CHARUCO})
                if board is not None and config.board_mode is CharucoBoardMode.AUTO:
                    board = board.model_copy(update={"square_length_mm": config.charuco_board.square_length_mm})
                    config = config.model_copy(update={"charuco_board": board, "board_mode": CharucoBoardMode.EXPLICIT})
                job = await self._app.create_posthoc_calibration_pipeline(
                    recording_info=recording_info, calibration_config=config)
            except Exception as error:
                self._report_failure(recording_info=recording_info, error=error)
                raise
            finally:
                self._active = None
            return StoppedCalibrationRecording(recording_info=recording_info, job_id=job.id)

    async def _stop_cameras(self) -> RecordingInfo | None:
        """The recording that has ended, also when it was something else that ended it."""
        active = self._active
        try:
            stopped = await self._app.stop_recording_all()
        except CameraStateConflict:
            if active is None:
                raise
            stopped = None
        except Exception as error:
            if active is not None and not self._cameras_are_recording():
                # The cameras have let go of the recording, so there is nothing left that a second stop could end.
                for pipeline in self._live_pipelines():
                    await self._leave(pipeline, recording_info=active.recording_info, keep_detections=True)
                self._active = None
                self._report_failure(recording_info=active.recording_info, error=error)
            raise
        # Whatever stopped the cameras had the videos written to the end before it let go of them.
        return stopped or (active.recording_info if active is not None else None)

    def _report_failure(self, *, recording_info: RecordingInfo, error: Exception) -> None:
        """Every window waits for the job of a recording that has ended, not only the one that asked for the end."""
        self._app.posthoc_pipeline_manager.report_failed_calibration(recording_info=recording_info, error=error)

    def _cameras_are_recording(self) -> bool:
        groups = self._app.camera_group_manager.camera_groups.values()
        return any(group.to_state().recording_in_progress for group in groups)

    def _live_pipelines(self) -> list[RealtimePipeline]:
        return [pipeline for pipeline in self._app.realtime_pipeline_manager.pipelines.values() if pipeline.alive]

    async def _follow(
        self, pipeline: RealtimePipeline, *, recording_info: RecordingInfo, config: PosthocCalibrationPipelineConfig,
    ) -> bool:
        self._asked_to_follow.add(pipeline.id)
        try:
            await asyncio.to_thread(pipeline.begin_calibration_capture, recording_info=recording_info, config=config)
        except Exception:
            logger.exception(f"The live view [{pipeline.id}] cannot follow this calibration recording")
            return False
        return True

    @staticmethod
    async def _leave(
        pipeline: RealtimePipeline, *, recording_info: RecordingInfo, keep_detections: bool,
    ) -> CharucoBoardDefinition | None:
        try:
            return await pipeline.finish_calibration_capture(
                recording_info=recording_info, keep_detections=keep_detections)
        except Exception:
            logger.exception(f"The live view [{pipeline.id}] did not go back to its settings from before the calibration")
            return None

    async def _watch(self, active: ActiveCalibrationRecording) -> None:
        """SkellyCam has a stop of its own, closing the cameras stops a recording too, and live tracking takes seconds to
        start, so that the recording can have begun before it."""
        was_recording = False
        while self._app.should_continue:
            await asyncio.sleep(self.poll_s)
            if self._active is not active:
                return
            if self._cameras_are_recording():
                was_recording = True
                late = [pipeline for pipeline in self._live_pipelines() if pipeline.id not in self._asked_to_follow]
                if late:
                    async with self._lock:
                        if self._active is active:
                            for pipeline in late:
                                await self._follow(pipeline, recording_info=active.recording_info, config=active.config)
            elif was_recording and not self._lock.locked():
                try:
                    await self.stop(config=active.config)
                except Exception:
                    logger.exception(f"Could not calibrate the recording {active.recording_info.recording_name}")
                return
