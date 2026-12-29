"""
RealtimePipeline: a long-lived pipeline attached to a CameraGroup.

Runs indefinitely, processing live camera frames through detection and
(optionally) triangulation. Behavior changes dynamically via config updates
published through the pubsub system.

Calibration or Kinematic reconstructions-specific orchestration (start/stop recording, triggering posthoc
calibration) is NOT here — it belongs in the PipelineManager or route handlers.
"""
import asyncio
import logging
import multiprocessing
import multiprocessing.synchronize
import threading
import time
import uuid
from _thread import RLock as RLockType
from dataclasses import dataclass, field, replace
from skellytracker.core.tracker.tracker_presets import DlcTrackerMetadata, dlc_tracker_metadata
from queue import Empty

from pydantic import BaseModel, ConfigDict
from skellycam.core.camera.config.camera_config import CameraConfigs
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition
from freemocap.core.pipeline.realtime.capture_group import CaptureGroup
from skellycam.core.ipc.process_management.worker_registry import WorkerRegistry
from skellycam.core.types.type_overloads import CameraIdString, CameraGroupIdString

from freemocap.core.pipeline.inference_service import InferenceService
from freemocap.core.pipeline.abcs.pipeline_ipc import PipelineIPC
from freemocap.core.pipeline.realtime.camera_node import CameraNode
from freemocap.core.pipeline.realtime.live_tracking import LiveTracking
from freemocap.core.pipeline.realtime.realtime_aggregator_node import RealtimeAggregatorNode
from freemocap.core.pipeline.realtime.realtime_pipeline_config import RealtimePipelineConfig
from freemocap.core.pipeline.realtime.realtime_skeleton_inference_node import (
    RealtimeSkeletonInferenceNode,
)
from freemocap.core.types.type_overloads import PipelineIdString, TopicSubscriptionQueue, FrameNumberInt
from freemocap.pubsub.pubsub_manager import PubSubTopicManager
from freemocap.core.tasks.calibration.calibration_task_config import PosthocCalibrationPipelineConfig
from freemocap.core.tasks.calibration.shared.board_on_ground import BoardOnGround
from freemocap.core.tasks.calibration.shared.calibration_update import CalibrationUpdateRequest
from freemocap.core.tasks.calibration.shared.loaded_calibration import LoadedCalibration
from freemocap.core.tracking.board_selection import CharucoBoardMode
from freemocap.pubsub.pubsub_topics import (
    BoardRecognizedMessage,
    BoardRecognizedTopic,
    CalibrationDetectionsSavedMessage,
    CalibrationDetectionsSavedTopic,
    CalibrationRecordingStateMessage,
    CalibrationRecordingStateTopic,
    CalibrationUpdateCommand,
    CalibrationUpdateResultMessage,
    CalibrationUpdateResultTopic,
    GroundPlaneSetMessage,
    GroundPlaneSetTopic,
    SetGroundPlaneMessage,
    SetGroundPlaneTopic,
    AggregationNodeOutputTopic,
    AggregationNodeOutputMessage,
    PipelineConfigUpdateMessage,
    PipelineConfigUpdateTopic,
    SkeletonFitterResetTopic,
)

logger = logging.getLogger(__name__)

RESULT_DELIVERY_S = 0.05
"""The longest a result takes from its ready event to this process, which it reaches through a queue and a thread."""


class RealtimePipelineState(BaseModel):
    """Serializable snapshot of pipeline state (for API responses)."""
    model_config = ConfigDict(validate_assignment=True, frozen=True)
    id: PipelineIdString
    camera_group_id: CameraGroupIdString
    alive: bool
    calibration_loaded: bool


@dataclass
class RealtimePipeline:
    id: PipelineIdString
    camera_group: CaptureGroup
    config: RealtimePipelineConfig
    camera_nodes: dict[CameraIdString, CameraNode]
    aggregation_node: RealtimeAggregatorNode
    skeleton_inference_node: RealtimeSkeletonInferenceNode | None
    aggregation_output_subscription: TopicSubscriptionQueue
    pipeline_config_subscription: TopicSubscriptionQueue
    result_ready_event: multiprocessing.synchronize.Event
    result_consumed_event: multiprocessing.synchronize.Event
    ipc: PipelineIPC
    pubsub: PubSubTopicManager
    worker_registry: WorkerRegistry
    inference_service: InferenceService
    started: bool = False
    tracker_metadata: DlcTrackerMetadata | None = None
    _latest_aggregation_output: AggregationNodeOutputMessage | None = None
    # `config` is what the workers run, derived from this. None as long as it is exactly the user's settings.
    _tracking: LiveTracking | None = None
    _detections_saved_subscription: TopicSubscriptionQueue | None = None
    _board_recognized_subscription: TopicSubscriptionQueue | None = None
    # Commands and the recognized board change what is tracked from different threads.
    _config_lock: RLockType = field(default_factory=threading.RLock, repr=False)
    _calibration_update_subscription: TopicSubscriptionQueue | None = None
    _calibration_update_task: asyncio.Task[LoadedCalibration] | None = None
    board_on_ground: BoardOnGround | None = None
    """Where the user has set the ground plane since the calibration view was opened. The next calibration stands on it."""
    _board_on_ground_geometry: dict[CameraIdString, tuple[int, int, int]] | None = None
    _ground_plane_subscription: TopicSubscriptionQueue | None = None
    _ground_plane_lock: asyncio.Lock = field(default_factory=asyncio.Lock, repr=False)

    @property
    def tracking(self) -> LiveTracking:
        return self._tracking or LiveTracking(settings=self.config)

    @property
    def settings(self) -> RealtimePipelineConfig:
        """What the user chose. While calibrating, something else runs."""
        return self.tracking.settings

    @property
    def calibration_update_pending(self) -> bool:
        return (
            self._calibration_update_task is not None
            and not self._calibration_update_task.done()
        )

    @property
    def applied_filter_config(self):
        """Settings on the latest completed aggregator frame, if one exists."""
        output = self._latest_aggregation_output
        return output.pipeline_config.aggregator_config.realtime_filter_config if output is not None else None

    async def save_calibration_transform(
        self, *, request: CalibrationUpdateRequest,
    ) -> LoadedCalibration:
        if self.calibration_update_pending:
            raise ValueError("A calibration save is already in progress.")
        if self.tracking.calibration is not None:
            raise ValueError("Finish calibration recording before saving a transform.")
        if not self.alive:
            raise ValueError("The realtime pipeline is no longer running.")
        if self._calibration_update_subscription is None:
            self._calibration_update_subscription = self.pubsub.get_subscription(
                CalibrationUpdateResultTopic,
            )
        self._calibration_update_task = asyncio.create_task(
            self._save_calibration_transform(request=request),
        )
        # A disconnected HTTP client must not cancel the runtime-state handoff.
        return await asyncio.shield(self._calibration_update_task)

    async def _save_calibration_transform(
        self, *, request: CalibrationUpdateRequest,
    ) -> LoadedCalibration:
        command = CalibrationUpdateCommand(
            request_id=str(uuid.uuid4()), request=request,
        )
        self.pubsub.publish(
            topic_type=PipelineConfigUpdateTopic,
            message=PipelineConfigUpdateMessage(
                pipeline_config=self.config,
                calibration_update=command,
            ),
        )
        subscription = self._calibration_update_subscription
        assert subscription is not None
        while True:
            try:
                result: CalibrationUpdateResultMessage = subscription.get_nowait()
            except Empty:
                if not self.alive:
                    raise ValueError(
                        "The pipeline stopped before confirming the save. "
                        "Reload the calibration to check its saved state."
                    )
                await asyncio.sleep(0.05)
                continue
            if result.request_id != command.request_id:
                continue
            if result.error is not None:
                raise ValueError(result.error)
            if result.calibration is None:
                raise ValueError("The worker returned no saved calibration.")
            self._forget_reference_transform()
            return result.calibration

    def _forget_reference_transform(self) -> None:
        """The worker has just saved it with the calibration, or replaced it by another ground plane."""
        with self._config_lock:
            settings = self.settings.model_copy(deep=True)
            settings.aggregator_config.reference_transform = None
            self._tracking = replace(self.tracking, settings=settings)
            self.config = self._tracking.config()

    async def set_ground_plane(self) -> GroundPlaneSetMessage:
        """The board lies on the ground now. The calibration in use stands on it at once, the next one when it is made."""
        # A disconnected HTTP client must not cancel the runtime-state handoff.
        return await asyncio.shield(asyncio.create_task(self._set_ground_plane()))

    async def _set_ground_plane(self, *, timeout_s: float = 10.0) -> GroundPlaneSetMessage:
        async with self._ground_plane_lock:
            if self.calibration_update_pending:
                raise ValueError("Wait for the calibration save before setting the ground plane.")
            if self._ground_plane_subscription is None:
                self._ground_plane_subscription = self.pubsub.get_subscription(GroundPlaneSetTopic)
            request_id = str(uuid.uuid4())
            self.pubsub.publish(SetGroundPlaneTopic, SetGroundPlaneMessage(request_id=request_id))
            give_up_at = time.perf_counter() + timeout_s
            while self.alive and time.perf_counter() < give_up_at:
                try:
                    answer: GroundPlaneSetMessage = self._ground_plane_subscription.get_nowait()
                except Empty:
                    await asyncio.sleep(0.01)
                    continue
                if answer.request_id != request_id:
                    continue
                if answer.error is not None:
                    raise ValueError(answer.error)
                self.board_on_ground = answer.board_on_ground
                self._board_on_ground_geometry = self._current_camera_geometry() if answer.board_on_ground is not None else None
                if answer.calibration is not None:
                    self._forget_reference_transform()
                return answer
            raise ValueError("Live tracking did not answer.")

    @property
    def alive(self) -> bool:
        if self.camera_group.error is not None:
            return False
        if not self.started:
            return False
        nodes_alive = (
                all(node.is_alive for node in self.camera_nodes.values())
                and self.aggregation_node.is_alive
        )
        if self.skeleton_inference_node is not None:
            nodes_alive = nodes_alive and self.skeleton_inference_node.is_alive
        return nodes_alive

    @property
    def camera_group_id(self) -> CameraGroupIdString:
        return self.camera_group.id

    @property
    def failure(self) -> str | None:
        if self.camera_group.error is not None:
            return self.camera_group.error
        nodes = [*self.camera_nodes.values(), self.aggregation_node]
        if self.skeleton_inference_node is not None:
            nodes.append(self.skeleton_inference_node)
        failures = [f"{node.worker.name} exited with code {node.worker.failure_exitcode}"
                    for node in nodes if node.worker.failure_exitcode is not None]
        return "; ".join(failures) if failures else None

    @property
    def camera_ids(self) -> list[CameraIdString]:
        return list(self.camera_nodes.keys())

    @property
    def camera_configs(self) -> CameraConfigs:
        return self.camera_group.configs

    def covers(self, camera_ids: list[CameraIdString] | None) -> bool:
        """Whether it tracks exactly these cameras. None stands for all that are connected."""
        return set(self.camera_ids) == set(self.camera_configs if camera_ids is None else camera_ids)

    @classmethod
    def create(
            cls,
            *,
            camera_group: CaptureGroup,
            worker_registry: WorkerRegistry,
            pipeline_config: RealtimePipelineConfig,
            inference_service: InferenceService,
            realtime_camera_ids: list[CameraIdString] | None = None,
            board_only: bool = False,
    ) -> "RealtimePipeline":
        tracking = LiveTracking(settings=pipeline_config, board_only=board_only)
        pipeline_config = tracking.config()
        global_kill_flag = camera_group.ipc.global_kill_flag
        tracker_metadata = cls._tracker_metadata_for(pipeline_config)

        # ONE id for the pipeline and its IPC — the aggregator's output message
        # carries ipc.pipeline_id, and consumers look the pipeline up by its id.
        pipeline_id: PipelineIdString = str(uuid.uuid4())[:6]

        ipc = PipelineIPC.create(
            global_kill_flag=global_kill_flag,
            heartbeat_timestamp=worker_registry.heartbeat_timestamp,
            pipeline_id=pipeline_id,
        )
        pubsub = PubSubTopicManager.create(
            global_kill_flag=global_kill_flag,
        )

        created_nodes = []
        try:
            # Use the realtime subset if provided, otherwise all cameras in the group.
            # The camera group is always started with all selected cameras so their
            # shared memory exists; we just choose which ones feed the pipeline nodes.
            pipeline_camera_ids: list[CameraIdString] = (
                [cid for cid in camera_group.configs.keys() if cid in realtime_camera_ids]
                if realtime_camera_ids is not None
                else list(camera_group.configs.keys())
            )

            camera_nodes = {}
            for camera_id in pipeline_camera_ids:
                camera_nodes[camera_id] = CameraNode.create(
                    camera_id=camera_id,
                    worker_registry=worker_registry,
                    camera_shm_dto=camera_group.shm.to_dto().camera_shm_dtos[camera_id],
                    config=pipeline_config.camera_node_config,
                    execution_provider=pipeline_config.skeleton_inference_node_config.execution_provider,
                    ipc=ipc,
                    pubsub=pubsub,
                    skeleton_inference_centralized=(
                        pipeline_config.use_centralized_inference
                    ),
                    log_pipeline_times=pipeline_config.log_pipeline_times,
                )
                created_nodes.append(camera_nodes[camera_id])

            skeleton_inference_node: RealtimeSkeletonInferenceNode | None = None
            if (pipeline_config.use_centralized_inference
                    and pipeline_config.camera_node_config.skeleton_tracking_enabled):
                skeleton_inference_node = RealtimeSkeletonInferenceNode.create(
                    inference_service=inference_service,
                    camera_group_id=camera_group.id,
                    camera_ids=pipeline_camera_ids,
                    worker_registry=worker_registry,
                    camera_group_shm_dto=camera_group.shm.to_dto(),
                    config=pipeline_config,
                    ipc=ipc,
                    pubsub=pubsub,
                )

            if skeleton_inference_node is not None:
                created_nodes.append(skeleton_inference_node)

            # Backpressure events between the aggregator and the websocket consumer.
            # The aggregator processes one frame, publishes the result, clears
            # `result_consumed_event`, and sets `result_ready_event`. The consumer
            # waits on `result_ready_event`, grabs the result, then flips the events
            # in the opposite order — releasing the aggregator to start the next
            # frame. Initial state: nothing is ready, but the slot is "consumed"
            # (free), so the aggregator can produce its first frame immediately.
            result_ready_event = multiprocessing.Event()
            result_consumed_event = multiprocessing.Event()
            result_consumed_event.set()

            skeleton_fitter_reset_sub = pubsub.get_subscription(
                SkeletonFitterResetTopic,
            )

            aggregation_node = RealtimeAggregatorNode.create(
                camera_group_id=camera_group.id,
                camera_ids=pipeline_camera_ids,
                worker_registry=worker_registry,
                camera_group_shm_dto=camera_group.shm.to_dto(),
                config=pipeline_config,
                ipc=ipc,
                pubsub=pubsub,
                result_ready_event=result_ready_event,
                result_consumed_event=result_consumed_event,
                skeleton_fitter_reset_sub=skeleton_fitter_reset_sub,
            )

            created_nodes.append(aggregation_node)

            aggregation_output_subscription = pubsub.get_subscription(
                AggregationNodeOutputTopic,
            )
            pipeline_config_subscription = pubsub.get_subscription(
                PipelineConfigUpdateTopic,
            )

            return cls(
                id=pipeline_id,
                camera_group=camera_group,
                config=pipeline_config,
                _tracking=tracking,
                camera_nodes=camera_nodes,
                aggregation_node=aggregation_node,
                skeleton_inference_node=skeleton_inference_node,
                aggregation_output_subscription=aggregation_output_subscription,
                pipeline_config_subscription=pipeline_config_subscription,
                _board_recognized_subscription=pubsub.get_subscription(BoardRecognizedTopic),
                result_ready_event=result_ready_event,
                result_consumed_event=result_consumed_event,
                ipc=ipc,
                pubsub=pubsub,
                worker_registry=worker_registry,
                inference_service=inference_service,
                tracker_metadata=tracker_metadata,
            )
        except BaseException:
            try:
                _shutdown_pipeline_nodes(ipc=ipc, nodes=created_nodes, pubsub=pubsub)
            except Exception:
                logger.exception("Cleanup after realtime pipeline construction failure also failed")
            finally:
                camera_group.close_transport()
            raise

    def start(self) -> None:
        if self.started:
            raise RuntimeError(f"RealtimePipeline {self.id} already started")
        self.started = True

        logger.info(
            f"Starting RealtimePipeline [{self.id}] for camera group "
            f"[{self.camera_group_id}] with cameras {self.camera_ids}"
        )

        try:
            if not self.camera_group.started:
                logger.debug("Starting camera group...")
                self.camera_group.start()

            self.aggregation_node.start()

            # Start the request consumer before camera nodes. Native sessions
            # are loaded lazily when the first inference request arrives.
            if self.skeleton_inference_node is not None:
                logger.info(
                    f"Starting centralized SkeletonInferenceNode for pipeline [{self.id}]"
                )
                self.skeleton_inference_node.start()

            for camera_id, node in self.camera_nodes.items():
                node.start()

            threading.Thread(
                target=self._follow_board_recognition, name=f"BoardRecognition-{self.id}", daemon=True,
            ).start()
            logger.info(f"RealtimePipeline [{self.id}] — all workers started")
        except BaseException:
            try:
                self.shutdown()
            except Exception:
                logger.exception("Cleanup after realtime pipeline startup failure also failed")
            raise

    def shutdown(self) -> None:
        """Release this pipeline's nodes and queues, including already-dead workers."""
        self.started = False
        nodes = [*self.camera_nodes.values()]
        if self.skeleton_inference_node is not None:
            nodes.append(self.skeleton_inference_node)
        nodes.append(self.aggregation_node)
        try:
            _shutdown_pipeline_nodes(ipc=self.ipc, nodes=nodes, pubsub=self.pubsub)
        finally:
            self.camera_group.close_transport()

    def update_config(self, new_config: RealtimePipelineConfig, *, board_only: bool | None = None) -> None:
        """Change the user's settings. `board_only` goes on or off with them, or stays as it is."""
        with self._config_lock:
            self._track(self.tracking.with_settings(new_config, board_only=board_only))

    def _track(self, tracking: LiveTracking) -> None:
        self._run_config(tracking.config())
        self._tracking = tracking
        if not tracking.board_only and tracking.calibration is None:
            # By the time somebody calibrates again, the cameras may have been moved.
            self.board_on_ground = None
            self._board_on_ground_geometry = None

    def _run_config(self, new_config: RealtimePipelineConfig) -> None:
        """Keep inference subscribed while paused; create its worker before enabling it."""
        if self.calibration_update_pending:
            raise ValueError("Wait for the calibration save before changing pipeline settings.")
        if new_config.use_centralized_inference != self.config.use_centralized_inference:
            raise ValueError("Changing inference execution mode requires restarting the pipeline")

        old_detector = self.config.camera_node_config.detector_type
        new_detector = new_config.camera_node_config.detector_type
        node = self.skeleton_inference_node
        inference_changed = (
            new_config.skeleton_inference_node_config != self.config.skeleton_inference_node_config
            or new_config.camera_node_config.skeleton_settings != self.config.camera_node_config.skeleton_settings
        )
        metadata_changed = (inference_changed or new_config.camera_node_config.skeleton_tracking_enabled
                            != self.config.camera_node_config.skeleton_tracking_enabled)
        tracker_metadata = self._tracker_metadata_for(new_config) if metadata_changed else self.tracker_metadata
        if node is not None and (old_detector != new_detector or inference_changed):
            node.shutdown()
            self.skeleton_inference_node = None
            node = None

        if (new_config.use_centralized_inference
                and new_config.camera_node_config.skeleton_tracking_enabled
                and (node is None or not node.is_alive)):
            node = RealtimeSkeletonInferenceNode.create(
                inference_service=self.inference_service,
                camera_group_id=self.camera_group.id,
                camera_ids=list(self.camera_nodes),
                worker_registry=self.worker_registry,
                camera_group_shm_dto=self.camera_group.shm.to_dto(),
                config=new_config,
                ipc=self.ipc,
                pubsub=self.pubsub,
            )
            node.start()
            self.skeleton_inference_node = node

        self.pubsub.publish(
            topic_type=PipelineConfigUpdateTopic,
            message=PipelineConfigUpdateMessage(pipeline_config=new_config),
        )
        self.config = new_config
        self.tracker_metadata = tracker_metadata

    @staticmethod
    def _tracker_metadata_for(config: RealtimePipelineConfig) -> DlcTrackerMetadata | None:
        camera = config.camera_node_config
        if camera.detector_type == "dlc" and camera.skeleton_tracking_enabled:
            return dlc_tracker_metadata(sidecar_path=camera.dlc_model_path)
        return None

    def _current_camera_geometry(self) -> dict[CameraIdString, tuple[int, int, int]]:
        return {
            camera_id: (camera.rotation.value, camera.width, camera.height)
            for camera_id, camera in self.camera_configs.items()
            if camera_id in self.camera_nodes
        }

    def begin_calibration_capture(
        self, *, recording_info: RecordingInfo, config: PosthocCalibrationPipelineConfig,
    ) -> None:
        """Track only the board, in every frame, and keep what is found until `finish_calibration_capture`."""
        if self.calibration_update_pending:
            raise ValueError("Wait for the calibration save before changing recording mode.")
        if self._detections_saved_subscription is None:
            self._detections_saved_subscription = self.pubsub.get_subscription(CalibrationDetectionsSavedTopic)
        if (self.board_on_ground is not None
                and self._board_on_ground_geometry is not None
                and self._board_on_ground_geometry != self._current_camera_geometry()):
            self.board_on_ground = None
            self._board_on_ground_geometry = None
        with self._config_lock:
            if config.board_mode is CharucoBoardMode.AUTO:
                # The board that is tracked now is more likely the right one than the one entered last.
                config = config.model_copy(update={"charuco_board": self.config.camera_node_config.charuco_board.model_copy(
                    update={"square_length_mm": config.charuco_board.square_length_mm})})
            self._track(replace(self.tracking, calibration=config, recognized_board=None))
        logger.info(f"RealtimePipeline [{self.id}]: tracking only the board while a calibration is recorded")
        self.pubsub.publish(CalibrationRecordingStateTopic, CalibrationRecordingStateMessage(
            recording_info=recording_info, is_active=True, align_to_ground_plane=config.use_groundplane,
            board_on_ground=self.board_on_ground,
            image_sizes={camera_id: (camera.width, camera.height)
                         for camera_id, camera in self.camera_configs.items() if camera_id in self.camera_nodes},
        ))

    async def finish_calibration_capture(
        self, *, recording_info: RecordingInfo, keep_detections: bool = True, timeout_s: float = 10.0,
    ) -> CharucoBoardDefinition | None:
        """Get the detections written and go back to what was tracked before. Returns the board the cameras saw."""
        if self.tracking.calibration is None:
            return None
        self.pubsub.publish(CalibrationRecordingStateTopic, CalibrationRecordingStateMessage(
            recording_info=recording_info, is_active=False, keep_detections=keep_detections,
        ))
        board = None
        if keep_detections:
            board = await self._wait_for_saved_detections(recording_info=recording_info, timeout_s=timeout_s)
        await asyncio.to_thread(self._end_calibration_capture)
        return board

    async def _wait_for_saved_detections(
        self, *, recording_info: RecordingInfo, timeout_s: float,
    ) -> CharucoBoardDefinition | None:
        give_up_at = time.perf_counter() + timeout_s
        while self.alive and time.perf_counter() < give_up_at:
            try:
                saved: CalibrationDetectionsSavedMessage = self._detections_saved_subscription.get_nowait()
            except Empty:
                await asyncio.sleep(0.01)
                continue
            if saved.recording_uuid == recording_info.recording_uuid:
                return saved.board
        logger.warning(
            f"RealtimePipeline [{self.id}] did not save its board detections; the calibration will detect every frame itself"
        )
        return None

    def _end_calibration_capture(self) -> None:
        with self._config_lock:
            self._track(replace(self.tracking, calibration=None))

    def use_recognized_board(self, board: CharucoBoardDefinition) -> None:
        """Switch from AUTO to the board a camera recognized, with the square size that was entered for it."""
        with self._config_lock:
            if self.config.camera_node_config.charuco_board_mode is not CharucoBoardMode.AUTO:
                return
            logger.info(f"RealtimePipeline [{self.id}]: the board is {board.squares_x}x{board.squares_y}")
            self._track(replace(self.tracking, recognized_board=board))

    def _follow_board_recognition(self) -> None:
        while self.started:
            try:
                recognized: BoardRecognizedMessage = self._board_recognized_subscription.get(timeout=0.5)
            except Empty:
                continue
            except (OSError, EOFError, ValueError):
                return  # the queue was closed
            try:
                self.use_recognized_board(recognized.board)
            except Exception:
                logger.exception(f"RealtimePipeline [{self.id}] could not switch to the recognized board")

    async def update_camera_configs(self, camera_configs: CameraConfigs) -> CameraConfigs:
        self.board_on_ground = None  # its pixels are those of the images from before
        self._board_on_ground_geometry = None
        return await self.camera_group.update_camera_settings(
            requested_configs=camera_configs,
        )

    async def wait_for_result_ready(self, timeout: float) -> bool:
        """Block (off the event loop) until the aggregator has a result ready.

        Returns True if a result became available within `timeout`, False on
        timeout. Used by the websocket relay to avoid spinning on a polling
        loop while the aggregator is processing the next frame.
        """
        return await asyncio.to_thread(self._wait_for_result, timeout)

    def _wait_for_result(self, timeout: float) -> bool:
        if not self.result_ready_event.wait(timeout):
            return False
        # The event overtakes the result it announces. Coming back without it costs the caller a frame.
        give_up_at = time.perf_counter() + RESULT_DELIVERY_S
        while self.aggregation_output_subscription.empty() and time.perf_counter() < give_up_at:
            time.sleep(0.0005)
        return True

    def get_latest_aggregator_output(
        self,
        if_newer_than: FrameNumberInt,
    ) -> AggregationNodeOutputMessage | None:
        """Retain the newest output and serve each connection's independent cursor."""
        if not self.alive:
            return None

        aggregation_output: AggregationNodeOutputMessage | None = None
        # Publication reaches the queue before the producer clears consumed and
        # sets ready. Draining early would let that clear erase our acknowledgement.
        while self.result_ready_event.is_set():
            try:
                candidate = self.aggregation_output_subscription.get_nowait()
            except Empty:
                break
            aggregation_output = candidate

        if aggregation_output is not None:
            self._latest_aggregation_output = aggregation_output
            self.result_ready_event.clear()
            self.result_consumed_event.set()
        latest = self._latest_aggregation_output
        return latest if latest is not None and latest.frame_number > if_newer_than else None


def _shutdown_pipeline_nodes(*, ipc, nodes, pubsub) -> None:
    """Stop only owned nodes before closing their transport; preserve shared services."""
    errors = []
    for node in nodes:
        node.worker.mark_stopping()
    ipc.shutdown_pipeline()
    for node in nodes:
        try:
            node.shutdown()
        except Exception as error:
            errors.append(error)
    # A thread that failed to stop may still be reading its queues.
    if not any(node.is_alive for node in nodes):
        try:
            pubsub.close()
        except Exception as error:
            errors.append(error)
    if errors:
        raise ExceptionGroup("Realtime pipeline cleanup failed", errors)
