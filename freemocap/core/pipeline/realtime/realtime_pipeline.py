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
import uuid
from dataclasses import dataclass
from skellytracker.core.legacy.tracker.tracker_presets import DlcTrackerMetadata, dlc_tracker_metadata
from queue import Empty

from pydantic import BaseModel, ConfigDict
from skellycam.core.camera.config.camera_config import CameraConfigs
from freemocap.core.pipeline.realtime.capture_group import CaptureGroup
from skellycam.core.ipc.process_management.worker_registry import WorkerRegistry
from skellycam.core.types.type_overloads import CameraIdString, CameraGroupIdString

from freemocap.core.pipeline.inference_service import InferenceService
from freemocap.core.pipeline.abcs.pipeline_ipc import PipelineIPC
from freemocap.core.pipeline.realtime.camera_node import CameraNode
from freemocap.core.pipeline.realtime.realtime_aggregator_node import RealtimeAggregatorNode
from freemocap.core.pipeline.realtime.realtime_pipeline_config import RealtimePipelineConfig
from freemocap.core.pipeline.realtime.charuco_recorder_node import CharucoRecorderNode
from freemocap.core.pipeline.realtime.realtime_skeleton_inference_node import (
    RealtimeSkeletonInferenceNode,
)
from freemocap.core.types.type_overloads import PipelineIdString, TopicSubscriptionQueue, FrameNumberInt
from freemocap.pubsub.pubsub_manager import PubSubTopicManager
from freemocap.core.tasks.calibration.shared.calibration_update import CalibrationUpdateRequest
from freemocap.core.tasks.calibration.shared.loaded_calibration import LoadedCalibration
from freemocap.pubsub.pubsub_topics import (
    PipelineTimingMessage,
    PipelineTimingTopic,
    CalibrationUpdateCommand,
    CalibrationUpdateResultMessage,
    CalibrationUpdateResultTopic,
    AggregationNodeOutputTopic,
    AggregationNodeOutputMessage,
    PipelineConfigUpdateMessage,
    PipelineConfigUpdateTopic,
    SkeletonFitterResetTopic,
)

logger = logging.getLogger(__name__)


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
    charuco_recorder_node: CharucoRecorderNode | None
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
    # Config stashed while a calibration recording temporarily forces Charuco-only
    # mode (skeleton inference paused). None whenever not in that mode.
    _pre_calibration_config: RealtimePipelineConfig | None = None
    _calibration_update_subscription: TopicSubscriptionQueue | None = None
    _calibration_update_task: asyncio.Task[LoadedCalibration] | None = None
    _timing_subscription: TopicSubscriptionQueue | None = None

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
        if self._pre_calibration_config is not None:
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
            config = self.config.model_copy(deep=True)
            config.aggregator_config.reference_transform = None
            self.config = config
            return result.calibration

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
        if self.charuco_recorder_node is not None:
            nodes_alive = nodes_alive and self.charuco_recorder_node.is_alive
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
        if self.charuco_recorder_node is not None:
            nodes.append(self.charuco_recorder_node)
        failures = [f"{node.worker.name} exited with code {node.worker.failure_exitcode}"
                    for node in nodes if node.worker.failure_exitcode is not None]
        return "; ".join(failures) if failures else None

    @property
    def camera_ids(self) -> list[CameraIdString]:
        return list(self.camera_nodes.keys())

    @property
    def camera_configs(self) -> CameraConfigs:
        return self.camera_group.configs

    @classmethod
    def create(
            cls,
            *,
            camera_group: CaptureGroup,
            worker_registry: WorkerRegistry,
            pipeline_config: RealtimePipelineConfig,
            inference_service: InferenceService,
            realtime_camera_ids: list[CameraIdString] | None = None,
    ) -> "RealtimePipeline":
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

            charuco_recorder_node: CharucoRecorderNode | None = None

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
                camera_nodes=camera_nodes,
                aggregation_node=aggregation_node,
                skeleton_inference_node=skeleton_inference_node,
                charuco_recorder_node=charuco_recorder_node,
                aggregation_output_subscription=aggregation_output_subscription,
                pipeline_config_subscription=pipeline_config_subscription,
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

            if self.charuco_recorder_node is not None:
                self.charuco_recorder_node.start()
                logger.info(f"CharucoRecorderNode started for pipeline [{self.id}]")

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
        if self.charuco_recorder_node is not None:
            nodes.append(self.charuco_recorder_node)
        nodes.append(self.aggregation_node)
        try:
            _shutdown_pipeline_nodes(ipc=self.ipc, nodes=nodes, pubsub=self.pubsub)
        finally:
            self.camera_group.close_transport()

    def update_config(self, new_config: RealtimePipelineConfig) -> None:
        """Keep inference subscribed while paused; create its worker before enabling it."""
        if self.calibration_update_pending:
            raise ValueError("Wait for the calibration save before changing pipeline settings.")
        if new_config.use_centralized_inference != self.config.use_centralized_inference:
            raise ValueError("Changing inference execution mode requires restarting the pipeline")

        new_config = new_config.model_copy(update={
            "camera_node_config": new_config.camera_node_config.with_running_pipeline(self.config.camera_node_config)})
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

    def enter_calibration_charuco_only_mode(self) -> None:
        """Pause skeleton inference for the duration of a calibration recording.

        Skeleton inference is the realtime throughput bottleneck; with it off the
        pipeline keeps up with (ideally) every recorded frame, so the
        CharucoRecorderNode can cache far more observations for posthoc calibration
        to reuse. Restored by ``exit_calibration_charuco_only_mode``. No-op if
        skeleton tracking is already off. Best-effort: posthoc re-detects any frame
        the cache lacks, so coverage only affects speed, never correctness.
        """
        if self.calibration_update_pending:
            raise ValueError("Wait for the calibration save before changing recording mode.")
        if self._pre_calibration_config is not None:
            return  # already in Charuco-only mode
        if not self.config.camera_node_config.skeleton_tracking_enabled:
            return  # nothing to pause

        self._pre_calibration_config = self.config
        # model_copy(update=...) builds new instances rather than mutating, so this
        # is safe regardless of whether the config models are frozen, and leaves the
        # stashed pre-calibration config untouched for restore.
        charuco_only_camera_config = self.config.camera_node_config.model_copy(
            update={"skeleton_tracking_enabled": False},
        )
        charuco_only_config = self.config.model_copy(
            update={"camera_node_config": charuco_only_camera_config},
        )
        logger.info(
            f"RealtimePipeline [{self.id}]: entering Charuco-only mode for "
            f"calibration recording (skeleton inference paused)"
        )
        self.update_config(charuco_only_config)

    def exit_calibration_charuco_only_mode(self) -> None:
        """Restore the config saved by ``enter_calibration_charuco_only_mode``,
        re-enabling skeleton inference. No-op if not currently in Charuco-only mode.
        """
        if self._pre_calibration_config is None:
            return
        logger.info(
            f"RealtimePipeline [{self.id}]: exiting Charuco-only mode — "
            f"restoring skeleton inference"
        )
        restored_config = self._pre_calibration_config.model_copy(deep=True)
        # Recording temporarily changes detector activity, not the user's live
        # filter settings. Preserve adjustments made while calibration ran.
        restored_config.aggregator_config.realtime_filter_config = self.config.aggregator_config.realtime_filter_config
        self.update_config(restored_config)
        self._pre_calibration_config = None

    async def update_camera_configs(self, camera_configs: CameraConfigs) -> CameraConfigs:
        return await self.camera_group.update_camera_settings(
            requested_configs=camera_configs,
        )

    async def wait_for_result_ready(self, timeout: float) -> bool:
        """Block (off the event loop) until the aggregator has a result ready.

        Returns True if a result became available within `timeout`, False on
        timeout. Used by the websocket relay to avoid spinning on a polling
        loop while the aggregator is processing the next frame.
        """
        return await asyncio.to_thread(self.result_ready_event.wait, timeout)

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

    def drain_timing_messages(self) -> list[PipelineTimingMessage]:
        """The timing messages published since the last drain.

        The first call subscribes, so a reader that starts in the middle of a run gets the
        messages from then on; `release_timing_subscription` ends it.
        """
        if self._timing_subscription is None:
            self._timing_subscription = self.pubsub.get_subscription(PipelineTimingTopic)
        messages: list[PipelineTimingMessage] = []
        while True:
            try:
                messages.append(self._timing_subscription.get_nowait())
            except Empty:
                return messages
            except (ValueError, OSError):
                # The queue closed with its pipeline after the caller checked `alive`.
                return messages

    def release_timing_subscription(self) -> None:
        if self._timing_subscription is not None:
            self.pubsub.release_subscription(PipelineTimingTopic, self._timing_subscription)
            self._timing_subscription = None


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
