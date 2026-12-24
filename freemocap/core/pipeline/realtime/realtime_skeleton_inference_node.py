"""Realtime frame-request adapter for the application inference service."""
from collections import deque
from contextlib import ExitStack
import logging
from dataclasses import dataclass
from multiprocessing.sharedctypes import Synchronized
from queue import Empty
from concurrent.futures import CancelledError, TimeoutError
from skellycam.core.ipc.process_management.managed_worker import WorkerMode
from freemocap.core.pipeline.inference_service import InferenceService, InferenceMode, InferenceRegistration, InferenceRequest
from freemocap.core.tracking.tracker_factory import tracker_session_requests
from freemocap.core.tracking.capture_timing import tracker_capture_timestamp_ms

import cv2
import numpy as np
from numpy.typing import NDArray
from skellycam.core.ipc.process_management.worker_registry import WorkerRegistry
from skellycam.core.ipc.shared_memory.camera_group_shared_memory import (
    CameraGroupSharedMemory,
    CameraGroupSharedMemoryDTO,
)
from skellycam.core.ipc.shared_memory.camera_shared_memory_ring_buffer import (
    CameraSharedMemoryRingBuffer,
)
from skellycam.core.types.type_overloads import (
    CameraGroupIdString,
    CameraIdString,
    TopicSubscriptionQueue,
)
from skellycam.utilities.wait_functions import wait_1ms
from skellytracker.core.data_primitives.observation import Observation  # noqa: TC002

from freemocap.core.pipeline.abcs.pipeline_ipc import PipelineIPC
from freemocap.core.pipeline.abcs.source_node_abc import SourceNode
from freemocap.core.pipeline.realtime.realtime_pipeline_config import RealtimePipelineConfig
from freemocap.core.pipeline.pipeline_stage_timer import PipelineStageTimer
from freemocap.core.pipeline.pipeline_timing_events import (
    PREDICT_BATCH, SKELETON_INFERENCE, SkellytrackerTimingEvents, batch_event, perf_counter_ns,
)
from freemocap.core.types.type_overloads import TopicPublicationQueue
from freemocap.pubsub.pubsub_manager import PubSubTopicManager
from freemocap.pubsub.pubsub_topics import (
    PipelineConfigUpdateMessage,
    PipelineConfigUpdateTopic,
    ProcessFrameNumberMessage,
    ProcessFrameNumberTopic,
    SkeletonInferenceResultMessage,
    SkeletonInferenceResultTopic,
    PipelineTimingTopic,
)

logger = logging.getLogger(__name__)

# A frame gives about one record per node span; the bound only matters if draining stops.
_MAX_TIMING_RECORDS = 1024


@dataclass
class RealtimeSkeletonInferenceNode(SourceNode):
    """Thread adapter that submits live multiframes to shared inference."""

    subscription_owner: PubSubTopicManager | None = None
    owned_subscriptions: tuple = ()

    def shutdown(self) -> None:
        super().shutdown()
        if self.subscription_owner is not None:
            for topic, subscription in self.owned_subscriptions:
                self.subscription_owner.release_subscription(topic, subscription)
            self.owned_subscriptions = ()

    @classmethod
    def create(
            cls,
            *,
            camera_group_id: CameraGroupIdString,
            camera_ids: list[CameraIdString],
            worker_registry: WorkerRegistry,
            camera_group_shm_dto: CameraGroupSharedMemoryDTO,
            config: RealtimePipelineConfig,
            ipc: PipelineIPC,
            pubsub: PubSubTopicManager,
            inference_service: InferenceService,
    ) -> "RealtimeSkeletonInferenceNode":
        with ExitStack() as cleanup:
            frame_subscription = pubsub.get_subscription(ProcessFrameNumberTopic)
            cleanup.callback(pubsub.release_subscription, ProcessFrameNumberTopic, frame_subscription)
            config_subscription = pubsub.get_subscription(PipelineConfigUpdateTopic)
            cleanup.callback(pubsub.release_subscription, PipelineConfigUpdateTopic, config_subscription)
            shutdown_self_flag, worker = cls._create_worker(
                owner_shutdown_flag=ipc.pipeline_shutdown_flag,
                worker_mode=WorkerMode.THREAD,
                target=cls._run,
                name=f"CameraGroup-{camera_group_id}-SkeletonInferenceNode",
                worker_registry=worker_registry,
                log_queue=ipc.ws_queue,
                kwargs=dict(
                    inference_service=inference_service,
                    camera_group_id=camera_group_id,
                    camera_ids=camera_ids,
                    pipeline_config=config,
                    ipc=ipc,
                    camera_group_shm_dto=camera_group_shm_dto,
                    process_frame_number_sub=frame_subscription,
                    pipeline_config_sub=config_subscription,
                    skeleton_result_pub=pubsub.get_publication_queue(SkeletonInferenceResultTopic),
                    timing_pub=pubsub.get_publication_queue(PipelineTimingTopic),
                ),
            )
            node = cls(
                shutdown_self_flag=shutdown_self_flag,
                worker=worker,
                subscription_owner=pubsub,
                owned_subscriptions=((ProcessFrameNumberTopic, frame_subscription), (PipelineConfigUpdateTopic, config_subscription)),
            )
            cleanup.pop_all()
            return node

    @staticmethod
    def _run(
            *,
            camera_group_id: CameraGroupIdString,
            camera_ids: list[CameraIdString],
            pipeline_config: RealtimePipelineConfig,
            ipc: PipelineIPC,
            shutdown_self_flag: Synchronized,
            camera_group_shm_dto: CameraGroupSharedMemoryDTO,
            process_frame_number_sub: TopicSubscriptionQueue,
            pipeline_config_sub: TopicSubscriptionQueue,
            skeleton_result_pub: TopicPublicationQueue,
            timing_pub: TopicPublicationQueue,
            inference_service: InferenceService,
    ) -> None:
        logger.debug(f"RealtimeSkeletonInferenceNode [{camera_group_id}] initializing")

        with ExitStack() as cleanup:
            camera_group_shm = CameraGroupSharedMemory.recreate(
                shm_dto=camera_group_shm_dto,
                read_only=True,
            )
            cleanup.callback(camera_group_shm.close)
            camera_shms: dict[CameraIdString, CameraSharedMemoryRingBuffer] = {
                camera_id: CameraSharedMemoryRingBuffer.recreate(
                    dto=camera_group_shm_dto.camera_shm_dtos[camera_id],
                    read_only=True,
                )
                for camera_id in camera_ids
            }

            for camera_shm in camera_shms.values():
                cleanup.callback(camera_shm.close)

            log_pipeline_times = pipeline_config.log_pipeline_times
            timer = (
                PipelineStageTimer(name=f"SkeletonInferenceNode-{camera_group_id}")
                if log_pipeline_times else None
            )
            timing_records: deque[dict] | None = deque(maxlen=_MAX_TIMING_RECORDS) if timer is not None else None
            timing_events = SkellytrackerTimingEvents(pipeline_id=ipc.pipeline_id)

            settings = pipeline_config.camera_node_config
            from freemocap.core.tracking.tracker_factory import tracker_config_for_settings
            tracker_config = tracker_config_for_settings(settings)
            client = inference_service.register(InferenceRegistration(
                pipeline_id=ipc.pipeline_id, mode=InferenceMode.REALTIME,
                tracker_config=tracker_config, pipeline=settings.tracking_pipeline, camera_ids=tuple(camera_ids),
                sessions=() if settings.tracking_pipeline is not None else tracker_session_requests(config=tracker_config, batch_size=len(camera_ids),
                    execution_provider=pipeline_config.skeleton_inference_node_config.execution_provider),
                shutdown_flag=ipc.pipeline_shutdown_flag,
                timing_sink=timing_records.append if timing_records is not None else None,
            ))

            frame_recarrays: dict[CameraIdString, np.recarray | None] = {
                cam_id: None for cam_id in camera_ids
            }

            try:
                logger.debug(
                    f"RealtimeSkeletonInferenceNode [{camera_group_id}] entering main loop"
                )
                while ipc.should_continue and not shutdown_self_flag.value:
                    wait_1ms()

                    # ---- Handle config updates ----
                    while True:
                        try:
                            msg: PipelineConfigUpdateMessage = pipeline_config_sub.get_nowait()
                        except Empty:
                            break
                        pipeline_config = msg.pipeline_config
                        logger.debug(
                            f"RealtimeSkeletonInferenceNode [{camera_group_id}] "
                            f"received config update (session changes require pipeline restart)"
                        )

                    # ---- Drain to latest frame number (drop stale) ----
                    latest_frame_msg: ProcessFrameNumberMessage | None = None
                    dropped_count = 0
                    while True:
                        try:
                            candidate = process_frame_number_sub.get_nowait()
                        except Empty:
                            break
                        if latest_frame_msg is not None:
                            dropped_count += 1
                        latest_frame_msg = candidate
                    if latest_frame_msg is None:
                        continue
                    if dropped_count and timer is not None:
                        timer.record("dropped_frames", float(dropped_count))

                    if not camera_group_shm.valid:
                        logger.debug(
                            f"RealtimeSkeletonInferenceNode [{camera_group_id}] "
                            f"shared memory invalidated, exiting"
                        )
                        break

                    requested_frame_number = latest_frame_msg.frame_number
                    if not pipeline_config.camera_node_config.skeleton_tracking_enabled:
                        skeleton_result_pub.put(SkeletonInferenceResultMessage(
                            frame_number=requested_frame_number,
                            per_camera_skeleton={cam_id: None for cam_id in camera_ids},
                        ))
                        continue

                    # ---- Read N images from per-camera ring buffers ----
                    t_read_ns = perf_counter_ns() if timer is not None else 0
                    images, ordered_camera_ids = _read_frames(
                        camera_ids=camera_ids,
                        camera_shms=camera_shms,
                        frame_recarrays=frame_recarrays,
                        requested_frame_number=requested_frame_number,
                    )
                    if timer is not None:
                        timer.record_task_event(batch_event(
                            "frame_read", requested_frame_number, t_read_ns, perf_counter_ns(), len(images)))

                    if not images:
                        skeleton_result_pub.put(
                            SkeletonInferenceResultMessage(
                                frame_number=requested_frame_number,
                                per_camera_skeleton={cam_id: None for cam_id in camera_ids},
                            ),
                        )
                        continue

                    # ---- Batched skeleton inference ----
                    t_inf_ns = perf_counter_ns() if timer is not None else 0
                    images_dict = {
                        cam_id: img
                        for cam_id, img in zip(ordered_camera_ids, images)
                    }
                    result = client.submit(InferenceRequest(frame_number=requested_frame_number, images=images_dict,
                        timestamp_ms=tracker_capture_timestamp_ms(
                            [frame_recarrays[cam_id] for cam_id in ordered_camera_ids])))
                    observations = _await_inference_result(result, ipc, shutdown_self_flag)
                    if observations is None:
                        return

                    if timer is not None:
                        predict_batch = batch_event(
                            PREDICT_BATCH, requested_frame_number, t_inf_ns, perf_counter_ns(), len(images))
                        timer.record_task_event(predict_batch)
                        timer.record("predict_per_camera", predict_batch.duration_ms / max(len(images), 1))
                        timer.extend_task_events(timing_events.convert(
                            [timing_records.popleft() for _ in range(len(timing_records))]))

                    # ---- Preserve raw detections; aggregator owns temporal processing ----
                    per_camera_skeleton: dict[CameraIdString, Observation | None] = dict(observations)

                    # Cameras whose frame we couldn't read get None.
                    for camera_id in camera_ids:
                        per_camera_skeleton.setdefault(camera_id, None)

                    skeleton_result_pub.put(
                        SkeletonInferenceResultMessage(
                            frame_number=requested_frame_number,
                            per_camera_skeleton=per_camera_skeleton,
                        ),
                    )
                    if timer is not None:
                        timer.maybe_flush(
                            publication_queue=timing_pub,
                            node_kind=SKELETON_INFERENCE,
                        )

                if client.failure is not None:
                    raise client.failure
            except Exception as e:
                logger.error(
                    f"Exception in RealtimeSkeletonInferenceNode [{camera_group_id}]: {e}",
                    exc_info=True,
                )
                ipc.shutdown_pipeline()
                raise
            finally:
                client.close()
                logger.debug(f"RealtimeSkeletonInferenceNode [{camera_group_id}] exiting")


def _await_inference_result(result, ipc, shutdown_self_flag):
    """Expected stop cancellation ends the adapter; unexpected cancellation remains an error."""
    while True:
        try:
            return result.result(timeout=0.05)
        except CancelledError:
            if not ipc.should_continue or shutdown_self_flag.value:
                return None
            raise
        except TimeoutError:
            if result.done():
                raise
            if not ipc.should_continue or shutdown_self_flag.value:
                return None


def _read_frames(
        *,
        camera_ids: list[CameraIdString],
        camera_shms: dict[CameraIdString, CameraSharedMemoryRingBuffer],
        frame_recarrays: dict[CameraIdString, np.recarray | None],
        requested_frame_number: int,
) -> tuple[list[NDArray[np.uint8]], list[CameraIdString]]:
    """Read frame `requested_frame_number` from each camera's ring buffer."""
    images: list[NDArray[np.uint8]] = []
    ordered_camera_ids: list[CameraIdString] = []

    for camera_id in camera_ids:
        camera_shm = camera_shms[camera_id]
        try:
            frame_recarray = camera_shm.get_data_by_index(
                index=requested_frame_number,
                rec_array=frame_recarrays[camera_id],
            )
        except Exception as e:
            logger.debug(
                f"Could not read frame {requested_frame_number} from camera "
                f"{camera_id}: {e!r}"
            )
            continue
        frame_recarrays[camera_id] = frame_recarray

        actual_frame_number = int(frame_recarray.frame_metadata.frame_number[0])
        if actual_frame_number != requested_frame_number:
            # Live buffers can advance while a request waits for inference.
            # Omit an unavailable frame rather than labeling another ordinal as it.
            continue

        rotation = frame_recarray.frame_metadata.camera_info.rotation
        if rotation != -1:
            image = cv2.rotate(
                src=frame_recarray.image[0],
                rotateCode=rotation[0],
            )
        else:
            image = frame_recarray.image[0]

        images.append(image)
        ordered_camera_ids.append(camera_id)

    return images, ordered_camera_ids
