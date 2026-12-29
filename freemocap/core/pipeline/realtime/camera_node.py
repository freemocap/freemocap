"""
RealtimeCameraNode: reads frames from shared memory, runs enabled trackers,
publishes CameraNodeOutputMessages.

Runs indefinitely until shutdown. Responds to pipeline config updates
(toggling trackers, changing charuco board params, etc).
"""
from skellytracker.core.sessions.execution_provider_name import ExecutionProviderName
from freemocap.core.tracking.capture_timing import tracker_capture_timestamp_ms
from freemocap.core.streaming.outputs.capture_time import camera_capture_timestamp_ns
from concurrent.futures import Future, ThreadPoolExecutor
import logging
import os
import queue
import time
import zlib
from dataclasses import dataclass
from multiprocessing.sharedctypes import Synchronized

from skellycam.core.ipc.process_management.managed_worker import WorkerMode
from skellycam.core.ipc.process_management.worker_registry import WorkerRegistry
from skellycam.core.ipc.shared_memory.camera_shared_memory_ring_buffer import CameraSharedMemoryRingBuffer
from skellycam.core.ipc.shared_memory.ring_buffer_shared_memory import SharedMemoryRingBufferDTO
from skellycam.core.types.type_overloads import CameraIdString, TopicSubscriptionQueue

from freemocap.core.pipeline.abcs.pipeline_ipc import PipelineIPC
from freemocap.core.pipeline.abcs.source_node_abc import SourceNode
from freemocap.core.pipeline.realtime.camera_node_config import CameraNodeConfig
from freemocap.core.types.type_overloads import TopicPublicationQueue
from freemocap.core.pipeline.pipeline_stage_timer import PipelineStageTimer
from freemocap.core.pipeline.realtime.temporal_pipeline import capture_timestamp
from freemocap.pubsub.pubsub_manager import PubSubTopicManager
from freemocap.core.tracking.board_selection import CharucoBoardMode
from freemocap.pubsub.pubsub_topics import (
    BoardRecognizedMessage,
    BoardRecognizedTopic,
    ProcessFrameNumberTopic,
    PipelineConfigUpdateTopic,
    CameraNodeOutputTopic,
    PipelineConfigUpdateMessage,
    ProcessFrameNumberMessage,
    CameraNodeOutputMessage,
    PipelineTimingTopic,
)

import numpy as np
from skellyforge.core.data_tensors.channel_values import ChannelValues
from skellytracker.core.data_primitives.keypoints import Keypoints

from skellytracker.core.data_primitives.observation import Observation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardSelector

logger = logging.getLogger(__name__)

_CHARUCO_MISS_SKIP_FRAMES = 10
"""After a frame where the board was not seen, skip charuco detection for this
many frames. One probe per window while the board is absent; a hit resumes
per-frame detection immediately."""
_BOARD_RECOGNITION_FRAMES = 6
"""Recognizing which board it is costs more than looking for a known one, so it is not done in every frame."""
_BOARD_RECOGNITION_IDLE_FRAMES = 18
"""Calmer recognition cadence outside active calibration capture so normal live tracking avoids frequent multi-dictionary scans."""


def _board_was_seen(observation: Observation | None) -> bool:
    """A board counts as seen when at least three corner positions are finite.

    Three non-collinear corners are the minimum a reconstruction can use, so the
    skip gate triggers exactly when the detector's output could not matter."""
    if observation is None:
        return False
    stage = observation.stages.get("charuco")
    keypoints = getattr(stage, "keypoints", None)
    if keypoints is None or keypoints.xyz is None or len(keypoints.xyz) == 0:
        return False
    return int(np.isfinite(keypoints.xyz).all(axis=1).sum()) >= 3


def _build_charuco_tracker_from_config(node_config: CameraNodeConfig):
    """Return (Tracker, CpuSession) for charuco detection."""
    from skellytracker.core.detectors.keypoint_detectors.charuco import (
        CharucoDetectorConfig,
        CharucoBoardDefinition,
    )
    from freemocap.core.tracking.tracker_factory import build_charuco_tracker

    board_def = CharucoBoardDefinition.create_letter_size_5x3()
    for stage in node_config.charuco_tracker_config.stages:
        for kp_det in stage.keypoint_detectors:
            if isinstance(kp_det, CharucoDetectorConfig):
                board_def = kp_det.board
                break
    return build_charuco_tracker(board_def)


def _build_skeleton_tracker_from_config(node_config: CameraNodeConfig, execution_provider=None):
    """Create Tracker's selected preset with application-owned resource lifetime."""
    from freemocap.core.tracking.execution_providers import application_provider
    from freemocap.core.tracking.tracker_factory import build_configured_tracker, tracker_config_for_settings
    execution_provider = application_provider(execution_provider)
    tracker = build_configured_tracker(config=tracker_config_for_settings(node_config),
                                       batch_size=1, execution_provider=execution_provider)
    return tracker, tracker.sessions.get("onnx", tracker.sessions.get("mediapipe"))


@dataclass
class CameraNode(SourceNode):
    camera_id: CameraIdString

    @classmethod
    def create(
            cls,
            *,
            camera_id: CameraIdString,
            camera_shm_dto: SharedMemoryRingBufferDTO,
            worker_registry: WorkerRegistry,
            config: CameraNodeConfig,
            ipc: PipelineIPC,
            pubsub: PubSubTopicManager,
            skeleton_inference_centralized: bool = False,
            log_pipeline_times: bool = False,
            execution_provider: ExecutionProviderName | None = None,
    ) -> "CameraNode":
        shutdown_self_flag, worker = cls._create_worker(
            owner_shutdown_flag=ipc.pipeline_shutdown_flag,
            worker_mode=config.worker_mode,
            target=cls._run,
            name=f"RealtimeCameraNode-{camera_id}",
            worker_registry=worker_registry,
            log_queue=ipc.ws_queue,
            kwargs=dict(
                camera_id=camera_id,
                ipc=ipc,
                config=config,
                camera_shm_dto=camera_shm_dto,
                skeleton_inference_centralized=skeleton_inference_centralized,
                log_pipeline_times=log_pipeline_times,
                execution_provider=execution_provider,
                process_frame_number_sub=pubsub.get_subscription(
                    ProcessFrameNumberTopic,
                ),
                pipeline_config_sub=pubsub.get_subscription(
                    PipelineConfigUpdateTopic,
                ),
                camera_output_pub=pubsub.get_publication_queue(
                    CameraNodeOutputTopic,
                ),
                timing_pub=pubsub.get_publication_queue(
                    PipelineTimingTopic,
                ),
                board_recognized_pub=pubsub.get_publication_queue(
                    BoardRecognizedTopic,
                ),
            ),
        )
        return cls(
            camera_id=camera_id,
            shutdown_self_flag=shutdown_self_flag,
            worker=worker,
        )

    @staticmethod
    def _run(
            *,
            camera_id: CameraIdString,
            ipc: PipelineIPC,
            config: CameraNodeConfig,
            process_frame_number_sub: TopicSubscriptionQueue,
            pipeline_config_sub: TopicSubscriptionQueue,
            camera_output_pub: TopicPublicationQueue,
            timing_pub: TopicPublicationQueue,
            board_recognized_pub: TopicPublicationQueue,
            shutdown_self_flag: Synchronized,
            camera_shm_dto: SharedMemoryRingBufferDTO,
            skeleton_inference_centralized: bool = False,
            log_pipeline_times: bool = False,
            execution_provider: ExecutionProviderName | None = None,
    ) -> None:
        import cv2
        from skellytracker.core.tracker.tracker_state import TrackerState

        if config.worker_mode is WorkerMode.PROCESS:
            # Cap OpenCV's per-process thread pool so N camera worker processes
            # do not each spawn cpu_count() threads and thrash the scheduler.
            cv2.setNumThreads(max(1, min(4, (os.cpu_count() or 4) // 4)))

        logger.debug(f"RealtimeCameraNode [{camera_id}] initializing")
        camera_shm = CameraSharedMemoryRingBuffer.recreate(
            dto=camera_shm_dto,
            read_only=False,
        )

        charuco_tracker = None
        charuco_session = None
        charuco_state = TrackerState()
        skeleton_tracker = None
        skeleton_session = None
        skeleton_state = TrackerState()

        # After a miss, skip detection for `_CHARUCO_MISS_SKIP_FRAMES` frames.
        charuco_skip_until_frame_number = -1
        board_selector: CharucoBoardSelector | None = None
        board_scan_executor: ThreadPoolExecutor | None = None
        board_scan_future: Future | None = None
        # Deterministic per-camera offset so synchronized cameras never run the
        # multi-dictionary board scan on the exact same frame.
        board_recognition_offset = zlib.crc32(str(camera_id).encode("utf-8"))

        try:
            if config.charuco_tracking_enabled and config.charuco_tracker_config is not None:
                charuco_tracker, charuco_session = _build_charuco_tracker_from_config(config)

            if (
                    config.skeleton_tracking_enabled
                    and config.skeleton_tracker_config is not None
                    and not skeleton_inference_centralized
            ):
                # In centralized GPU mode, the dedicated SkeletonInferenceNode owns
                # the ONNX session and serves all cameras via batched inference.
                skeleton_tracker, skeleton_session = _build_skeleton_tracker_from_config(config, execution_provider)

            frame_recarray: np.recarray | None = None
            timer = None
            if log_pipeline_times:
                timer = PipelineStageTimer(name=f"CameraNode-{camera_id}")

            logger.debug(f"RealtimeCameraNode [{camera_id}] entering main loop")
            while ipc.should_continue and not shutdown_self_flag.value:
                # ---- Handle config updates ----
                while True:
                    try:
                        update_msg: PipelineConfigUpdateMessage = pipeline_config_sub.get_nowait()
                    except queue.Empty:
                        break
                    new_provider = update_msg.pipeline_config.skeleton_inference_node_config.execution_provider
                    new_config: CameraNodeConfig = update_msg.pipeline_config.camera_node_config
                    logger.debug(f"RealtimeCameraNode [{camera_id}] received config update")

                    if (new_config.charuco_tracking_enabled and new_config.charuco_tracker_config is not None
                            and (new_config.charuco_tracker_config != config.charuco_tracker_config
                                 or new_config.charuco_tracking_enabled != config.charuco_tracking_enabled)):
                        if charuco_tracker is not None:
                            charuco_tracker.close()
                        charuco_tracker, charuco_session = _build_charuco_tracker_from_config(new_config)
                        charuco_state = TrackerState()
                        charuco_skip_until_frame_number = -1
                    elif not new_config.charuco_tracking_enabled:
                        if charuco_tracker is not None:
                            charuco_tracker.close()
                        charuco_tracker = None
                        charuco_session = None

                    if (
                            new_config.skeleton_tracking_enabled
                            and new_config.skeleton_tracker_config is not None
                            and not skeleton_inference_centralized
                            and (new_config.skeleton_settings != config.skeleton_settings
                                 or new_config.skeleton_tracking_enabled != config.skeleton_tracking_enabled
                                 or new_provider != execution_provider)
                    ):
                        if skeleton_tracker is not None:
                            skeleton_tracker.close()
                        skeleton_tracker, skeleton_session = _build_skeleton_tracker_from_config(new_config, new_provider)
                        skeleton_state = TrackerState()
                    elif not new_config.skeleton_tracking_enabled or skeleton_inference_centralized:
                        if skeleton_tracker is not None:
                            skeleton_tracker.close()
                        skeleton_tracker = None
                        skeleton_session = None

                    execution_provider = new_provider
                    config = new_config

                # ---- Check shared memory validity every iteration ----
                if not camera_shm.valid:
                    logger.debug(
                        f"RealtimeCameraNode [{camera_id}] "
                        f"shared memory invalidated, exiting"
                    )
                    break

                # ---- Block until a frame request arrives (up to 5ms) ----
                try:
                    frame_msg: ProcessFrameNumberMessage = process_frame_number_sub.get(timeout=0.005)
                except queue.Empty:
                    continue
                except InterruptedError:
                    # Windows Ctrl+C interrupts the wait syscall during
                    # shutdown; re-check the loop condition.
                    continue
                frame_recarray = camera_shm.get_data_by_index(
                    index=frame_msg.frame_number,
                    rec_array=frame_recarray,
                )

                image_rotation = int(frame_recarray.frame_metadata.camera_info.rotation[0])
                if image_rotation != -1:
                    image = cv2.rotate(
                        src=frame_recarray.image[0],
                        rotateCode=image_rotation,
                    )
                else:
                    image = frame_recarray.image[0]
                image_size = (int(image.shape[1]), int(image.shape[0]))

                actual_frame_number: int = int(frame_recarray.frame_metadata.frame_number[0])
                actual_camera_id: CameraIdString = frame_recarray.frame_metadata.camera_info.camera_id[0]
                if actual_camera_id != camera_id:
                    raise RuntimeError(
                        f"RealtimeCameraNode [{camera_id}]: expected camera ID {camera_id} "
                        f"but got frame with camera ID {actual_camera_id}"
                    )
                if actual_frame_number != frame_msg.frame_number:
                    logger.warning(
                        f"RealtimeCameraNode [{camera_id}]: requested frame {frame_msg.frame_number} "
                        f"but ring buffer contained frame {actual_frame_number} — possible ring buffer overwrite"
                    )
                skeleton_observation = None
                charuco_observation = None
                t_frame_start = time.perf_counter() if timer is not None else 0.0

                if skeleton_tracker is not None:
                    t0 = time.perf_counter() if timer is not None else 0.0
                    skeleton_observation, skeleton_state = skeleton_tracker.process_image(
                        image, actual_frame_number, skeleton_state,
                        timestamp_ms=tracker_capture_timestamp_ms([frame_recarray]),
                    )
                    if timer is not None:
                        timer.record("skeleton_detection", (time.perf_counter() - t0) * 1e3)

                if board_scan_future is not None and board_scan_future.done():
                    completed_scan = board_scan_future
                    board_scan_future = None
                    if (board := completed_scan.result()) is not None:
                        board_recognized_pub.put(BoardRecognizedMessage(board=board))

                board_recognition_interval = (
                    _BOARD_RECOGNITION_FRAMES if config.charuco_every_frame else _BOARD_RECOGNITION_IDLE_FRAMES
                )
                if charuco_tracker is None or config.charuco_board_mode is not CharucoBoardMode.AUTO:
                    board_selector = None
                    board_scan_future = None
                elif (
                    board_scan_future is None
                    and (actual_frame_number + board_recognition_offset) % board_recognition_interval == 0
                ):
                    board_selector = board_selector or CharucoBoardSelector()
                    if board_scan_executor is None:
                        board_scan_executor = ThreadPoolExecutor(
                            max_workers=1,
                            thread_name_prefix=f"board-select-{camera_id}",
                        )
                    # Copy to single-channel grayscale so the background probe never
                    # aliases the ring buffer or stalls the synchronized frame path.
                    gray_copy = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if image.ndim == 3 else image.copy()
                    board_scan_future = board_scan_executor.submit(
                        board_selector.observe_image,
                        image=gray_copy,
                    )

                if charuco_tracker is not None:
                    if config.charuco_every_frame or actual_frame_number > charuco_skip_until_frame_number:
                        t0 = time.perf_counter() if timer is not None else 0.0
                        charuco_observation, charuco_state = charuco_tracker.process_image(
                            image, actual_frame_number, charuco_state
                        )
                        if timer is not None:
                            timer.record("charuco_detection", (time.perf_counter() - t0) * 1e3)

                        if not _board_was_seen(charuco_observation):
                            # Board not in view: skip the next N frames instead of
                            # paying full-frame detection every frame. A hit leaves
                            # the gate open for per-frame detection immediately.
                            charuco_skip_until_frame_number = (
                                actual_frame_number + _CHARUCO_MISS_SKIP_FRAMES
                            )

                if timer is not None:
                    timer.record("total_camera_node", (time.perf_counter() - t_frame_start) * 1e3)

                camera_output_pub.put(
                    CameraNodeOutputMessage(
                        camera_id=actual_camera_id,
                        frame_number=actual_frame_number,
                        capture_timestamp_s=capture_timestamp(frame_recarray),
                        capture_timestamp_ns=camera_capture_timestamp_ns(frame_recarray),
                        image_rotation=image_rotation,
                        image_size=image_size,
                        charuco_observation=charuco_observation,
                        skeleton_observation=skeleton_observation,
                    ),
                )
                if timer is not None:
                    timer.maybe_flush(
                        publication_queue=timing_pub,
                        node_kind="camera",
                        camera_id=camera_id,
                    )

        except Exception as e:
            logger.exception(f"Exception in RealtimeCameraNode [{camera_id}]: {e}")
            ipc.shutdown_pipeline()
            raise
        finally:
            try:
                if board_scan_executor is not None:
                    board_scan_executor.shutdown(wait=False, cancel_futures=True)
            finally:
                try:
                    if charuco_tracker is not None:
                        charuco_tracker.close()
                finally:
                    try:
                        if skeleton_tracker is not None:
                            skeleton_tracker.close()
                    finally:
                        camera_shm.close()
            logger.debug(f"RealtimeCameraNode [{camera_id}] exiting")
