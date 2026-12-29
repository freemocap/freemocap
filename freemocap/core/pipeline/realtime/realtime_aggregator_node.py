"""
RealtimeAggregationNode: collects per-camera observations for each frame,
triangulates mediapipe and charuco observations (if calibration is valid),
filters the triangulated skeleton (One Euro smoothing + velocity gate) and
corrects it to rigid bone lengths, then publishes aggregated output.

Uses CalibrationStateTracker for graceful degradation: if triangulation fails
repeatedly, the calibration is invalidated and we continue publishing 2D-only
data until a new calibration file appears on disk.

Calibration hot-reload: the node polls the calibration file on disk once per
second. If the file has changed (e.g. after posthoc calibration completes),
the new calibration is loaded and the skeleton filter + velocity gate are reset.

Reconstruction runs ONCE PER TRACKED SKELETON on the filtered 3D keypoints — a session
tracking a person and a charuco board runs it twice. Each skeleton's bundle carries the
mapping that feeds it, the fitter that sizes it and the roll convention it opted into, and
``reconstruct_skeleton`` does the per-skeleton work; this node owns the shared parts
(triangulation, smoothing, gating) and the cross-frame state a pure function cannot hold.
The reset signal clears every skeleton's fit windows so the next ~window frames re-fit.
"""

from freemocap.core.tasks.triangulation.helpers.reprojection_diagnostics import NamedReprojectionDiagnostics
import logging
import multiprocessing.synchronize
import queue
import threading
import time
from dataclasses import dataclass, replace
from multiprocessing.sharedctypes import Synchronized
from pathlib import Path

import numpy as np
from filelock import Timeout
from skellyforge.core.data_tensors.channel_values import ChannelValues, SPATIAL_COMPONENTS
from skellyforge.core.biomechanics.ground_reference import (
    GRAVITY_ACCELERATION,
    extrapolated_center_of_mass,
)
from skellycam.core.ipc.process_management.worker_registry import WorkerRegistry
from skellycam.core.ipc.shared_memory.camera_group_shared_memory import (
    CameraGroupSharedMemory,
    CameraGroupSharedMemoryDTO,
)
from skellycam.core.types.type_overloads import (
    CameraGroupIdString,
    CameraIdString,
    TopicSubscriptionQueue,
)
from skellyforge.core.skeleton.skeleton_definition import SkeletonDefinition
from freemocap.core.pipeline.realtime.hand_observations import HandAssociation
from freemocap.core.skeletons.reconstruct_skeleton import reconstruct_skeleton
from freemocap.core.skeletons.segment_reliability import (
    AdaptiveReprojectionGate,
    keypoint_reprojection_stats,
    observe_healthy_frame_errors,
    resolve_anchor_segment_name,
)
from freemocap.core.skeletons.skeleton_reconstruction import SkeletonReconstruction
from skellyforge.core.skeleton.pose.model_scale_fitting import (
    scale_voting_segment_names,
)

from freemocap.core.skeletons.reconstruction_state import (
    SkeletonReconstructionState,
    streaming_model_scale_source,
    build_reconstruction_states,
)
from freemocap.core.skeletons.tracked_skeleton_set import (
    TrackedSkeletonSet,
    build_tracked_skeleton_set,
)
from freemocap.core.skeletons.tracked_skeleton_bundle import TrackedSkeletonBundle

from freemocap.core.pipeline.abcs.aggregator_node_abc import AggregatorNode
from freemocap.core.pipeline.abcs.pipeline_ipc import PipelineIPC
from freemocap.core.pipeline.realtime.realtime_pipeline_config import (
    RealtimePipelineConfig,
)
from freemocap.core.pipeline.pipeline_stage_timer import PipelineStageTimer
from freemocap.core.pipeline.pipeline_timing_reporter import PipelineTimingReporter
from freemocap.core.tasks.calibration.shared.calibration_camera_binding import (
    CalibrationMatchKind,
)
from freemocap.core.tasks.calibration.shared.calibration_state import (
    CalibrationStateTracker,
)
from freemocap.core.tasks.calibration.camera_matching.live_matching import LiveGeometryMatcher
from freemocap.core.tasks.calibration.live_capture.board_now import BoardNow
from freemocap.core.tasks.calibration.live_capture.live_capture import LiveCapture
from freemocap.core.tasks.calibration.live_check.live_check import LiveCalibrationCheck
from skellytracker.core.data_primitives.observation import Observation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition
from freemocap.core.tasks.triangulation.helpers.angulation_result import (
    AngulationResult,
)
from freemocap.core.pipeline.realtime.temporal_pipeline import TemporalPipeline
from freemocap.core.types.type_overloads import (
    TopicPublicationQueue,
    TrackedPointNameString,
)
from freemocap.pubsub.pubsub_manager import PubSubTopicManager
from freemocap.pubsub.pubsub_topics import (
    CalibrationDetectionsSavedMessage,
    CalibrationDetectionsSavedTopic,
    CalibrationRecordingStateMessage,
    CalibrationRecordingStateTopic,
    CalibrationUpdateResultMessage,
    CalibrationUpdateResultTopic,
    CameraNodeOutputMessage,
    CameraNodeOutputTopic,
    GroundPlaneSetMessage,
    GroundPlaneSetTopic,
    PipelineConfigUpdateTopic,
    ProcessFrameNumberTopic,
    ProcessFrameNumberMessage,
    AggregationNodeOutputMessage,
    LiveCameraCalibrationBinding,
    AggregationNodeOutputTopic,
    PipelineConfigUpdateMessage,
    SetGroundPlaneMessage,
    SetGroundPlaneTopic,
    SkeletonInferenceResultMessage,
    SkeletonInferenceResultTopic,
    PipelineTimingTopic,
)

# Cap on how many pending skeleton-inference results we hold while waiting for
# camera-node charuco outputs to arrive. Prevents unbounded memory growth if
# camera nodes lag (e.g. one camera unplugged). Older entries get dropped.
_MAX_PENDING_SKELETON_RESULTS: int = 2

# Max time to wait for a specific frame's skeleton-inference result before
# giving up on it and proceeding without a skeleton for that frame. Without
# this, a SkeletonInferenceNode restart (e.g. detector swap) orphans whatever
# frame request the old node's process was mid-flight on — its pub/sub
# subscription dies with it and the new node's subscription only sees
# requests published after it was created — so waiting unconditionally here
# would deadlock the whole pipeline (camera feed included) forever.
_SKELETON_RESULT_WAIT_TIMEOUT_SECONDS: float = 2.0
_SKELETON_RESULT_POLL_SECONDS: float = 0.005
"""Bounded wait on the skeleton-result queue while a frame's inference lands.

Small enough to keep frame pickup responsive, big enough that waiting costs
~nothing instead of burning the loop's core at 100%."""

from skellyforge.core.math.geometry.spatial_vectors import Point
from freemocap.core.reconstruction.coordinate_conventions import (
    CALIBRATION_TO_RECONSTRUCTION, RECONSTRUCTION_TO_CALIBRATION,
)

logger = logging.getLogger(__name__)

# How often (seconds) to poll the calibration file for changes
CALIBRATION_POLL_INTERVAL_SECONDS: float = 1.0


def _reproject_segment_origins(
    *,
    calibration,
    skeleton: SkeletonDefinition,
    segment_origins: ChannelValues,
) -> dict[CameraIdString, ChannelValues]:
    """Project the complete declared segment axis in one numerical operation."""
    segment_names = tuple(skeleton.segments)
    origins = RECONSTRUCTION_TO_CALIBRATION.convert_point(
        point=Point.from_prevalidated_array(array=segment_origins.aligned(segment_names))).array
    projected = calibration.triangulator.project(origins)
    binding = calibration.binding
    live_ids = binding.live_id_for_calibration_id if binding is not None else {}
    return {live_ids[source]: ChannelValues(segment_names, projected[index],
                ~np.isnan(projected[index]).any(axis=-1), component_names=('x', 'y'))
            for index, source in enumerate(calibration.triangulator.camera_ids) if source in live_ids}


def _publishable_calibration_bindings(
    *,
    calibration,
    live_camera_indices: dict[CameraIdString, int],
) -> tuple[LiveCameraCalibrationBinding, ...]:
    """Flatten the calibration binding into the per-camera form that goes on the wire.

    Emits an entry for EVERY live camera, matched or not. The websocket layer describes
    the whole live camera set from this; dropping unmatched cameras here is what used to
    leave the frontend with no way to know a camera had no usable calibration.
    """
    binding = calibration.binding
    return tuple(
        LiveCameraCalibrationBinding(
            live_camera_id=live_camera_id,
            camera_index=camera_index,
            match_kind=(
                binding.kind.value
                if binding is not None
                and binding.by_live_id.get(live_camera_id) is not None
                else CalibrationMatchKind.UNMATCHED.value
            ),
            calibration_camera_id=(
                model.id
                if binding is not None
                and (model := binding.by_live_id.get(live_camera_id))
                else None
            ),
            camera_model=(
                binding.by_live_id.get(live_camera_id) if binding is not None else None
            ),
        )
        for live_camera_id, camera_index in live_camera_indices.items()
    )


def _fill_extrapolated_center_of_mass(
    *,
    reconstruction: SkeletonReconstruction,
    state: SkeletonReconstructionState,
    enabled: bool,
) -> None:
    """Add this skeleton's XCoM, from the change in its centre of mass since last frame.

    Cross-frame state, which is why it lives on the skeleton's own reconstruction state
    rather than in the pure per-frame reconstruction. Per-skeleton so two tracked skeletons
    cannot borrow each other's velocity.

    This is the STREAMING estimate: a causal two-point backward difference, because a live
    frame cannot see t+1. A batch driver takes velocity from the whole trajectory via
    `center_of_mass_velocity` and feeds the SAME `extrapolated_center_of_mass` below. That
    difference is temporal policy, not a second implementation — do not "unify" them.

    Skipped entirely for a skeleton that did not opt into `extrapolated_center_of_mass`:
    XCoM is a balance quantity about a body standing on the ground, and it means nothing
    for a calibration board held in the air.
    """
    center_of_mass = reconstruction.center_of_mass
    if not enabled or center_of_mass is None:
        return
    now = time.perf_counter()
    previous = state.previous_center_of_mass
    if previous is not None and float(center_of_mass[2]) > 0.0:
        previous_center, previous_time = previous
        elapsed = now - previous_time
        if elapsed > 0:
            reconstruction.extrapolated_center_of_mass = extrapolated_center_of_mass(
                com=center_of_mass,
                com_velocity=(center_of_mass - previous_center) / elapsed,
                gravity=GRAVITY_ACCELERATION,
            )
    state.previous_center_of_mass = (center_of_mass.copy(), now)


def _log_reconstruction_observability(
    *,
    bundles: tuple[TrackedSkeletonBundle, ...],
    reconstructions: dict[str, SkeletonReconstruction],
    already_logged: set[str],
) -> None:
    """Say once per run when a skeleton is not reconstructing, and how badly.

    Once per run rather than per frame, and keyed by model so one skeleton going quiet
    cannot mask another's.
    """
    for bundle in bundles:
        reconstruction = reconstructions.get(bundle.model_id)
        expected = len(bundle.skeleton.segments)
        if reconstruction is None or not reconstruction.segment_rotations_world:
            key = f"{bundle.model_id}:no_orientations"
            if key not in already_logged:
                already_logged.add(key)
            continue
        solved = len(reconstruction.segment_rotations_world)
        if solved < expected:
            key = f"{bundle.model_id}:partial_orientations"
            if key not in already_logged:
                already_logged.add(key)
                missing = sorted(
                    set(bundle.skeleton.segments)
                    - set(reconstruction.segment_rotations_world)
                )
                logger.warning(
                    f"Skeleton {bundle.model_id!r} produced {solved}/{expected} "
                    f"orientations — unsolved segments: {missing}"
                )
        if reconstruction.fitted_scale_mm is None:
            key = f"{bundle.model_id}:no_scale"
            if key not in already_logged:
                already_logged.add(key)
                logger.info(
                    f"Skeleton {bundle.model_id!r} has no measured size yet, so its "
                    "segment lengths and fitted scale stay off the wire until a segment "
                    "that may set the scale is seen. Voting segments: "
                    f"{len(scale_voting_segment_names(skeleton=bundle.skeleton, measured_landmark_names=bundle.landmark_mapping.directly_measured_landmark_names))}"
                )


def _merge_angulation(*, angulation: AngulationResult | None, into_points: list[ChannelValues],
                      into_diagnostics: list[NamedReprojectionDiagnostics]) -> None:
    if angulation is None:
        return
    into_points.append(angulation.points)
    if angulation.diagnostics is not None:
        into_diagnostics.append(angulation.diagnostics)


def _save_detections(*, live_capture: LiveCapture, publication: TopicPublicationQueue) -> None:
    """Write what the live view found, and say so: the finished calibration waits for this before it starts."""
    try:
        live_capture.save_detections()
    except Exception:
        # The finished calibration detects every frame that is not in the file, so without one it only takes longer.
        logger.exception("Could not save the live board detections")
    publication.put(CalibrationDetectionsSavedMessage(
        recording_uuid=live_capture.recording_info.recording_uuid, board=live_capture.recognized_board,
    ))


def _set_ground_plane(
    *, request_id: str, board_now: BoardNow, board: CharucoBoardDefinition, live_capture: LiveCapture | None,
    calibration: CalibrationStateTracker, live_camera_indices: dict[CameraIdString, int],
) -> GroundPlaneSetMessage:
    """The board lies on the ground now: put the cameras on it that are being recorded, or else those of the calibration in use."""
    try:
        board_on_ground = board_now.on_ground(board=board)
    except ValueError as error:
        return GroundPlaneSetMessage(request_id=request_id, error=str(error))
    answer = GroundPlaneSetMessage(request_id=request_id, board_on_ground=board_on_ground)
    if live_capture is not None:
        live_capture.set_ground_plane(board_on_ground)
        return answer
    if calibration.check_for_update():
        calibration.bind_live_cameras(live_camera_indices=live_camera_indices)
    if calibration.is_applicable():
        try:
            answer.calibration = calibration.stand_on(board_on_ground=board_on_ground, board=board)
        except (ValueError, OSError, Timeout) as error:
            logger.warning(f"The calibration in use keeps its ground plane: {error}")
            answer.kept_calibration = str(error)
    return answer


@dataclass
class RealtimeAggregatorNode(AggregatorNode):
    @classmethod
    def create(
        cls,
        *,
        config: RealtimePipelineConfig,
        camera_group_id: CameraGroupIdString,
        camera_ids: list[CameraIdString],
        worker_registry: WorkerRegistry,
        camera_group_shm_dto: CameraGroupSharedMemoryDTO,
        ipc: PipelineIPC,
        pubsub: PubSubTopicManager,
        result_ready_event: multiprocessing.synchronize.Event,
        result_consumed_event: multiprocessing.synchronize.Event,
        skeleton_fitter_reset_sub: TopicSubscriptionQueue,
    ) -> "RealtimeAggregatorNode":
        shutdown_self_flag, worker = cls._create_worker(
            owner_shutdown_flag=ipc.pipeline_shutdown_flag,
            worker_mode=worker_registry.worker_mode,
            target=cls._run,
            name=f"CameraGroup-{camera_group_id}-AggregationNode",
            worker_registry=worker_registry,
            log_queue=ipc.ws_queue,
            kwargs=dict(
                pipeline_config=config,
                camera_group_id=camera_group_id,
                camera_ids=camera_ids,
                ipc=ipc,
                camera_group_shm_dto=camera_group_shm_dto,
                camera_node_sub=pubsub.get_subscription(
                    CameraNodeOutputTopic,
                ),
                skeleton_inference_sub=pubsub.get_subscription(
                    SkeletonInferenceResultTopic,
                ),
                pipeline_config_sub=pubsub.get_subscription(
                    PipelineConfigUpdateTopic,
                ),
                calibration_update_pub=pubsub.get_publication_queue(
                    CalibrationUpdateResultTopic,
                ),
                process_frame_number_pub=pubsub.get_publication_queue(
                    ProcessFrameNumberTopic,
                ),
                aggregation_output_pub=pubsub.get_publication_queue(
                    AggregationNodeOutputTopic,
                ),
                timing_pub=pubsub.get_publication_queue(
                    PipelineTimingTopic,
                ),
                timing_sub=pubsub.get_subscription(
                    PipelineTimingTopic,
                )
                if config.log_pipeline_times
                else None,
                result_ready_event=result_ready_event,
                result_consumed_event=result_consumed_event,
                skeleton_fitter_reset_sub=skeleton_fitter_reset_sub,
                calibration_recording_sub=pubsub.get_subscription(
                    CalibrationRecordingStateTopic,
                ),
                detections_saved_pub=pubsub.get_publication_queue(
                    CalibrationDetectionsSavedTopic,
                ),
                set_ground_plane_sub=pubsub.get_subscription(SetGroundPlaneTopic),
                ground_plane_set_pub=pubsub.get_publication_queue(GroundPlaneSetTopic),
            ),
        )
        return cls(
            shutdown_self_flag=shutdown_self_flag,
            worker=worker,
        )

    @staticmethod
    def _run(
        *,
        pipeline_config: RealtimePipelineConfig,
        camera_group_id: CameraGroupIdString,
        camera_ids: list[CameraIdString],
        ipc: PipelineIPC,
        shutdown_self_flag: Synchronized,
        camera_group_shm_dto: CameraGroupSharedMemoryDTO,
        camera_node_sub: TopicSubscriptionQueue,
        skeleton_inference_sub: TopicSubscriptionQueue,
        pipeline_config_sub: TopicSubscriptionQueue,
        calibration_update_pub: TopicPublicationQueue,
        process_frame_number_pub: TopicPublicationQueue,
        aggregation_output_pub: TopicPublicationQueue,
        timing_pub: TopicPublicationQueue,
        timing_sub: TopicSubscriptionQueue | None,
        result_ready_event: multiprocessing.synchronize.Event,
        result_consumed_event: multiprocessing.synchronize.Event,
        skeleton_fitter_reset_sub: TopicSubscriptionQueue,
        calibration_recording_sub: TopicSubscriptionQueue,
        detections_saved_pub: TopicPublicationQueue,
        set_ground_plane_sub: TopicSubscriptionQueue,
        ground_plane_set_pub: TopicPublicationQueue,
    ) -> None:
        logger.debug(f"RealtimeAggregationNode [{camera_group_id}] initializing")
        if multiprocessing.current_process().name != "MainProcess":
            # Aggregator only runs tiny OpenCV calls (projectPoints / Rodrigues /
            # findEssentialMat on <=200 points); cap its pool to 1 thread so it
            # never contends with CameraNodes or ONNX workers.
            import cv2
            cv2.setNumThreads(1)
        aggregator_config = pipeline_config.aggregator_config
        camera_group_shm = CameraGroupSharedMemory.recreate(
            shm_dto=camera_group_shm_dto,
            read_only=True,
        )
        _configured_calib_path = aggregator_config.calibration_toml_path
        calibration = CalibrationStateTracker.create_and_try_load(
            calibration_toml_path=Path(_configured_calib_path)
            if _configured_calib_path
            else None,
            is_required=aggregator_config.calibration_required,
        )
        calibration.set_reference_transform(reference_transform=aggregator_config.reference_transform)
        # The live camera set this pipeline owns, with the structured index each
        # camera reports. Fixed for the pipeline's life, so binding is settled here.
        live_camera_indices = {
            cam_id: config.camera_index
            for cam_id, config in camera_group_shm.camera_configs.items()
            if cam_id in camera_ids
        }
        if calibration.is_valid:
            logger.info(
                f"RealtimeAggregationNode [{camera_group_id}] loaded calibration "
                f"from {calibration.calibration_path}"
            )
            calibration.bind_live_cameras(live_camera_indices=live_camera_indices)
        else:
            logger.info(
                f"RealtimeAggregationNode [{camera_group_id}] starting without "
                f"calibration — triangulation disabled"
            )

        filter_config = aggregator_config.realtime_filter_config
        geometry_matcher = LiveGeometryMatcher(calibration=calibration, camera_indices=live_camera_indices)
        calibration_check = LiveCalibrationCheck(calibration=calibration)
        live_capture: LiveCapture | None = None
        board_now = BoardNow()

        hand_association = HandAssociation()
        hand_states = {}
        temporal_pipeline = TemporalPipeline(filter_config)
        adaptive_reproj_gate = AdaptiveReprojectionGate()

        detector_type = pipeline_config.camera_node_config.detector_type
        # Every skeleton this run tracks, each bundled with what reconstructs it. Built
        # once per run — every recording gets fresh fit windows, no module globals — and
        # rebuilt when the detector changes, because which landmarks are MEASURED (as
        # opposed to constructed from authored ratios) is a property of its mapping.
        skeleton_set: TrackedSkeletonSet = build_tracked_skeleton_set(
            camera_node_config=pipeline_config.camera_node_config,
            anchor_segment_name=aggregator_config.anchor_segment_name,
            segment_scale_mode=aggregator_config.segment_scale_mode,
            anisotropic_segment_scaling=aggregator_config.anisotropic_segment_scaling,
            scale_source_for=streaming_model_scale_source(
                window_frames=filter_config.segment_scale_window_frames
            ),
        )
        current_scale_mode = aggregator_config.segment_scale_mode
        current_anisotropic_scaling = aggregator_config.anisotropic_segment_scaling

        skeleton_fitting_enabled: bool = aggregator_config.skeleton_fitting_enabled

        camera_node_outputs: dict[CameraIdString, CameraNodeOutputMessage | None] = {
            cam_id: None for cam_id in camera_ids
        }
        # Pending skeleton inference results keyed by frame_number. Populated
        # by the centralized SkeletonInferenceNode (when GPU mode is on);
        # consumed when the matching camera outputs arrive for that frame.
        pending_skeleton_results: dict[int, dict[CameraIdString, object | None]] = {}
        # Wall-clock time we started waiting on the currently-expected frame's
        # skeleton result; None when not waiting. Reset whenever the wait
        # resolves (found, or times out and is abandoned).
        skeleton_wait_started_at: float | None = None
        latest_requested_frame: int = -1
        last_received_frame: int = -1
        last_source_geometry: dict[CameraIdString, tuple[int | None, tuple[int, int] | None]] | None = None
        last_calibration_poll: float = time.perf_counter()

        log_pipeline_times = pipeline_config.log_pipeline_times
        timer = (
            PipelineStageTimer(name=f"AggregatorNode-{camera_group_id}")
            if log_pipeline_times
            else None
        )
        t_frame_requested: float = time.perf_counter() if timer is not None else 0.0
        # Skip the first frame_collection_wait / loop_time samples — those
        # measure aggregator-startup → first-frame-arrival, which is dominated
        # by camera warmup (~5-7s) and is not a steady-state metric.
        recorded_first_frame: bool = False
        # Observability: log each failure class ONCE per run per skeleton, not per frame.
        skeleton_observability_logged: set[str] = set()

        timing_reporter: PipelineTimingReporter | None = None
        timing_reporter_stop: threading.Event | None = None
        if log_pipeline_times and timing_sub is not None:
            timing_reporter_stop = threading.Event()
            timing_reporter = PipelineTimingReporter(
                name=str(camera_group_id),
                timing_sub=timing_sub,
                stop_event=timing_reporter_stop,
                expected_camera_count=len(camera_ids),
            )
            timing_reporter.start()

        try:
            previous_loop_tik = time.perf_counter() if timer is not None else 0.0
            logger.debug(
                f"RealtimeAggregationNode [{camera_group_id}] entering main loop"
            )
            while ipc.should_continue and not shutdown_self_flag.value:
                # ---- Handle config updates ----
                while True:
                    try:
                        msg: PipelineConfigUpdateMessage = (
                            pipeline_config_sub.get_nowait()
                        )
                    except queue.Empty:
                        break
                    if msg.calibration_update is not None:
                        command = msg.calibration_update
                        try:
                            saved = calibration.commit_reference_transform(
                                request=command.request,
                            )
                        except Exception as error:
                            logger.exception("Could not save calibration transform")
                            calibration_update_pub.put(CalibrationUpdateResultMessage(
                                request_id=command.request_id,
                                error=str(error),
                            ))
                            continue
                        pipeline_config = pipeline_config.model_copy(deep=True)
                        pipeline_config.aggregator_config.reference_transform = None
                        aggregator_config = pipeline_config.aggregator_config
                        calibration.bind_live_cameras(
                            live_camera_indices=live_camera_indices,
                        )
                        calibration_update_pub.put(CalibrationUpdateResultMessage(
                            request_id=command.request_id,
                            calibration=saved,
                        ))
                        continue
                    old_camera = pipeline_config.camera_node_config
                    new_camera = msg.pipeline_config.camera_node_config
                    if (old_camera.skeleton_settings != new_camera.skeleton_settings
                            or old_camera.skeleton_tracking_enabled != new_camera.skeleton_tracking_enabled):
                        hand_association.history.clear()
                        hand_states.clear()
                    pipeline_config = msg.pipeline_config
                    aggregator_config = pipeline_config.aggregator_config
                    previous_filter_config = filter_config
                    filter_config = aggregator_config.realtime_filter_config
                    temporal_pipeline.configure(filter_config)
                    if calibration.set_reference_transform(reference_transform=aggregator_config.reference_transform):
                        temporal_pipeline.reset()
                        adaptive_reproj_gate.reset()
                        skeleton_set.reset()
                        hand_states.clear()
                        skeleton_observability_logged.clear()
                    logger.info(
                        f"RealtimeAggregationNode [{camera_group_id}] received config update"
                    )
                    # Honor a live change to the calibration source path.
                    calibration.is_required = aggregator_config.calibration_required
                    _updated_calib_path = aggregator_config.calibration_toml_path
                    if calibration.set_source_path(
                        Path(_updated_calib_path) if _updated_calib_path else None
                    ):
                        temporal_pipeline.reset()
                        adaptive_reproj_gate.reset()
                        skeleton_set.reset()
                        hand_states.clear()
                        skeleton_observability_logged.clear()
                        logger.info(
                            f"RealtimeAggregationNode [{camera_group_id}] reloaded "
                            f"calibration from {calibration.calibration_path}"
                        )

                    # Rebuild biomechanics / skeleton rigidifier if the detector
                    # type changed (RTMPose <-> MediaPipe use different tracker
                    # keypoint names, so the loaded standard-human mapping would
                    # otherwise silently go stale) or if center-of-mass /
                    # skeleton-fitting were toggled on/off.
                    new_detector_type = pipeline_config.camera_node_config.detector_type
                    detector_type_changed = new_detector_type != detector_type
                    detector_type = new_detector_type
                    board_changed = new_camera.charuco_board != old_camera.charuco_board
                    if live_capture is not None:
                        live_capture.use_board(new_camera.charuco_board)

                    scale_mode_changed = (
                        aggregator_config.segment_scale_mode != current_scale_mode
                        or aggregator_config.anisotropic_segment_scaling != current_anisotropic_scaling
                    )
                    current_scale_mode = aggregator_config.segment_scale_mode
                    current_anisotropic_scaling = aggregator_config.anisotropic_segment_scaling
                    if (
                        detector_type_changed
                        or board_changed
                        or scale_mode_changed
                        or previous_filter_config.segment_scale_window_frames != filter_config.segment_scale_window_frames
                    ):
                        hand_states.clear()
                        if detector_type_changed:
                            temporal_pipeline.reset()
                            adaptive_reproj_gate.reset()
                        # A different detector measures different landmarks, so which
                        # segments may set a skeleton's scale changes with it. Rebuilding
                        # also drops the old detector's readings, which is right: they
                        # were measured through a different naming convention.
                        # Bundles AND their states together: the old detector's scale
                        # readings and roll carry must not survive into the new mapping.
                        skeleton_set = build_tracked_skeleton_set(
                            camera_node_config=pipeline_config.camera_node_config,
                            anchor_segment_name=aggregator_config.anchor_segment_name,
                            segment_scale_mode=aggregator_config.segment_scale_mode,
                            anisotropic_segment_scaling=aggregator_config.anisotropic_segment_scaling,
                            scale_source_for=streaming_model_scale_source(
                                window_frames=filter_config.segment_scale_window_frames
                            ),
                        )
                        logger.info(
                            f"RealtimeAggregationNode [{camera_group_id}] "
                            f"(re)loaded body biomechanics for detector_type={detector_type}"
                        )

                    # Anchor changes preserve scale windows and roll history, so the
                    # user can compare placement without restarting dimension fitting.
                    resolved_anchor = resolve_anchor_segment_name(aggregator_config.anchor_segment_name)
                    skeleton_set = replace(skeleton_set, bundles=tuple(
                        replace(bundle, anchor_segment_name=resolved_anchor)
                        if bundle.model_id == "standard_human" else bundle
                        for bundle in skeleton_set.bundles
                    ))
                    # Skeleton fitting is stateless — nothing to recreate.
                    skeleton_fitting_enabled = (
                        aggregator_config.skeleton_fitting_enabled
                    )

                # ---- A calibration recording starts or ends ----
                while True:
                    try:
                        recording_state: CalibrationRecordingStateMessage = calibration_recording_sub.get_nowait()
                    except queue.Empty:
                        break
                    if live_capture is not None:
                        if recording_state.keep_detections:
                            _save_detections(live_capture=live_capture, publication=detections_saved_pub)
                        live_capture.close()
                        live_capture = None
                        calibration.end_estimate()
                        calibration.bind_live_cameras(live_camera_indices=live_camera_indices)
                    if recording_state.is_active:
                        live_capture = LiveCapture(
                            recording_info=recording_state.recording_info,
                            board=pipeline_config.camera_node_config.charuco_board,
                            camera_indices=live_camera_indices, image_sizes=recording_state.image_sizes,
                            align_to_ground_plane=recording_state.align_to_ground_plane,
                            board_on_ground=recording_state.board_on_ground,
                        )
                        calibration.begin_estimate()
                    temporal_pipeline.reset()
                    adaptive_reproj_gate.reset()
                    skeleton_set.reset()
                    hand_states.clear()

                # ---- The user says that the board lies on the ground ----
                while True:
                    try:
                        request: SetGroundPlaneMessage = set_ground_plane_sub.get_nowait()
                    except queue.Empty:
                        break
                    answer = _set_ground_plane(
                        request_id=request.request_id, board_now=board_now,
                        board=pipeline_config.camera_node_config.charuco_board, live_capture=live_capture,
                        calibration=calibration, live_camera_indices=live_camera_indices)
                    if answer.calibration is not None:
                        pipeline_config = pipeline_config.model_copy(deep=True)
                        pipeline_config.aggregator_config.reference_transform = None
                        aggregator_config = pipeline_config.aggregator_config
                        calibration.bind_live_cameras(live_camera_indices=live_camera_indices)
                        temporal_pipeline.reset()
                        adaptive_reproj_gate.reset()
                        skeleton_set.reset()
                        hand_states.clear()
                        skeleton_observability_logged.clear()
                    ground_plane_set_pub.put(answer)

                # ---- Handle skeleton fitter reset signals ----
                # Drain unconditionally so the queue can't grow while skeleton
                # fitting is disabled; reset once if anything was requested.
                reset_requested = False
                while True:
                    try:
                        skeleton_fitter_reset_sub.get_nowait()
                    except queue.Empty:
                        break
                    reset_requested = True
                if reset_requested:
                    logger.info(
                        f"RealtimeAggregationNode [{camera_group_id}] skeleton fit reset"
                    )
                    adaptive_reproj_gate.reset()
                    skeleton_set.reset()
                    hand_states.clear()
                    skeleton_observability_logged.clear()

                # ---- Periodically check if calibration file changed on disk ----
                now = time.perf_counter()
                if now - last_calibration_poll >= CALIBRATION_POLL_INTERVAL_SECONDS:
                    last_calibration_poll = now
                    if calibration.check_for_update():
                        logger.info(
                            f"RealtimeAggregationNode [{camera_group_id}] "
                            f"hot-reloaded calibration from {calibration.calibration_path}"
                        )
                        calibration.bind_live_cameras(
                            live_camera_indices=live_camera_indices
                        )
                        # Coordinate frame may have changed — reset filter + gate + XCoM
                        # tracking, and the body scale with them: every reading in the
                        # fitter's windows was measured in the old frame's units.
                        temporal_pipeline.reset()
                        adaptive_reproj_gate.reset()
                        skeleton_set.reset()
                        hand_states.clear()
                        skeleton_observability_logged.clear()

                # ---- Request new frames if ready ----
                if not camera_group_shm.valid:
                    logger.debug(
                        f"RealtimeAggregationNode [{camera_group_id}] "
                        f"shared memory invalidated, exiting"
                    )
                    break
                current_multiframe_number = camera_group_shm.latest_multiframe_number
                # First-frame bootstrap and fallback. Normally, subsequent frames are
                # requested optimistically after camera collection completes (below).
                # This block handles startup (latest_requested_frame == -1) and the
                # rare case where the shm hadn't advanced at the optimistic-request point.
                if (
                    current_multiframe_number > latest_requested_frame
                    and last_received_frame >= latest_requested_frame
                    and result_consumed_event.is_set()
                ):
                    process_frame_number_pub.put(
                        ProcessFrameNumberMessage(
                            frame_number=current_multiframe_number,
                        ),
                    )
                    latest_requested_frame = current_multiframe_number
                    t_frame_requested = (
                        time.perf_counter() if timer is not None else 0.0
                    )

                # ---- Collect skeleton inference results (GPU mode) ----
                # Drained on every iteration so they're available whenever the
                # corresponding camera-node charuco outputs finish arriving.
                while True:
                    try:
                        skel_msg: SkeletonInferenceResultMessage = (
                            skeleton_inference_sub.get_nowait()
                        )
                    except queue.Empty:
                        break
                    pending_skeleton_results[skel_msg.frame_number] = (
                        skel_msg.per_camera_skeleton
                    )
                # Bound the pending dict so a lagging camera can't grow it forever.
                if len(pending_skeleton_results) > _MAX_PENDING_SKELETON_RESULTS:
                    oldest = sorted(pending_skeleton_results.keys())[
                        : len(pending_skeleton_results) - _MAX_PENDING_SKELETON_RESULTS
                    ]
                    for k in oldest:
                        pending_skeleton_results.pop(k, None)

                # ---- Collect camera node outputs ----
                # If camera outputs are already complete (we looped back waiting
                # for the skeleton inference result), skip collection — the
                # existing entries are still valid and we just need the skeleton.
                all_cam_ready = all(
                    isinstance(v, CameraNodeOutputMessage)
                    for v in camera_node_outputs.values()
                )
                if not all_cam_ready:
                    # Block up to 5ms for the next camera output instead of
                    # busy-polling with empty() + 1ms sleep — cuts CPU waste
                    # and removes polling overhead from the critical path.
                    try:
                        cam_output: CameraNodeOutputMessage = camera_node_sub.get(
                            timeout=0.005
                        )
                    except queue.Empty:
                        continue
                    except InterruptedError:
                        # Windows Ctrl+C interrupts the wait syscall during
                        # shutdown; re-check the loop condition.
                        continue
                    if cam_output.camera_id not in camera_ids:
                        raise ValueError(
                            f"Camera ID {cam_output.camera_id} not in "
                            f"camera IDs {list(camera_ids)}"
                        )
                    if cam_output.frame_number != latest_requested_frame:
                        raise RuntimeError(
                            f"WRONG FRAME from camera {cam_output.camera_id}: "
                            f"received frame {cam_output.frame_number} but expected "
                            f"{latest_requested_frame} (last_received={last_received_frame}). "
                            f"Camera processed the wrong frame — same frame sent twice?"
                        )
                    camera_node_outputs[cam_output.camera_id] = cam_output

                    if not all(
                        isinstance(v, CameraNodeOutputMessage)
                        for v in camera_node_outputs.values()
                    ):
                        continue

                # ---- In GPU mode, also wait for the skeleton inference result ----
                if (
                    pipeline_config.use_centralized_inference
                    and pipeline_config.camera_node_config.skeleton_tracking_enabled
                ):
                    expected_frame = next(
                        iter(camera_node_outputs.values())
                    ).frame_number
                    if expected_frame not in pending_skeleton_results:
                        now = time.perf_counter()
                        if skeleton_wait_started_at is None:
                            skeleton_wait_started_at = now
                        if (
                            now - skeleton_wait_started_at
                            > _SKELETON_RESULT_WAIT_TIMEOUT_SECONDS
                        ):
                            # The result for this frame is never coming — most
                            # likely the SkeletonInferenceNode was restarted
                            # (e.g. detector swap) mid-flight and its pub/sub
                            # subscription was orphaned. Give up on this frame's
                            # skeleton rather than deadlocking the pipeline
                            # (which would also freeze the frontend camera feed,
                            # since it's served from this node's output).
                            logger.warning(
                                f"Skeleton inference worker missed the {_SKELETON_RESULT_WAIT_TIMEOUT_SECONDS}s "
                                f"deadline for frame {expected_frame} in group {camera_group_id}; "
                                "publishing this frame without skeleton data"
                            )
                            skeleton_wait_started_at = None
                        else:
                            # Camera outputs are ready but skeleton inference
                            # hasn't caught up yet — WAIT on the result queue
                            # (bounded) instead of spinning hot through the
                            # whole loop body. This branch is steady state
                            # whenever the batched GPU call finishes after the
                            # camera nodes, which is the common case in the
                            # default configuration. The overall wait budget
                            # is still enforced above against
                            # `skeleton_wait_started_at`.
                            try:
                                skel_msg: SkeletonInferenceResultMessage = (
                                    skeleton_inference_sub.get(
                                        timeout=_SKELETON_RESULT_POLL_SECONDS,
                                    )
                                )
                                pending_skeleton_results[skel_msg.frame_number] = (
                                    skel_msg.per_camera_skeleton
                                )
                            except (queue.Empty, InterruptedError):
                                pass
                            continue
                    else:
                        # Splice the per-camera skeletons into each CameraNodeOutputMessage
                        # so downstream triangulation code (which reads
                        # `output.skeleton_observation`) needs no changes.
                        skeleton_per_camera = pending_skeleton_results.pop(
                            expected_frame
                        )
                        for cam_id, output_msg in camera_node_outputs.items():
                            if output_msg is not None:
                                output_msg.skeleton_observation = (
                                    skeleton_per_camera.get(cam_id)
                                )
                        skeleton_wait_started_at = None

                frame_numbers = [
                    msg.frame_number
                    for msg in camera_node_outputs.values()
                    if isinstance(msg, CameraNodeOutputMessage)
                ]
                if len(set(frame_numbers)) > 1:
                    logger.warning(
                        f"Frame number mismatch across cameras: {frame_numbers} "
                        f"(expected {latest_requested_frame})"
                    )

                last_received_frame = latest_requested_frame
                t_frame_start = time.perf_counter() if timer is not None else 0.0
                if timer is not None and recorded_first_frame:
                    timer.record(
                        "frame_collection_wait",
                        (t_frame_start - t_frame_requested) * 1e3,
                    )

                # ---- Optimistically request next frame before aggregating ----
                # result_consumed_event is guaranteed set at this point: we checked it
                # before requesting this frame and haven't published a result yet.
                # Camera nodes start detecting frame N+1 while we triangulate/filter N.
                frame_n_outputs = camera_node_outputs
                camera_node_outputs = {cam_id: None for cam_id in camera_ids}
                latest_shm_frame = camera_group_shm.latest_multiframe_number
                if latest_shm_frame > latest_requested_frame:
                    process_frame_number_pub.put(
                        ProcessFrameNumberMessage(frame_number=latest_shm_frame)
                    )
                    latest_requested_frame = latest_shm_frame
                    t_frame_requested = (
                        time.perf_counter() if timer is not None else 0.0
                    )
                elif latest_shm_frame < latest_requested_frame:
                    raise RuntimeError(
                        f"SHM frame counter went backwards: latest_shm_frame={latest_shm_frame} "
                        f"< latest_requested_frame={latest_requested_frame}. "
                        f"Ring buffer should be monotonically increasing."
                    )

                capture_times = [output.capture_timestamp_s for output in frame_n_outputs.values()
                                 if isinstance(output, CameraNodeOutputMessage)]
                if not capture_times or any(value is None for value in capture_times):
                    raise ValueError("Realtime filtering requires capture timestamps from every camera")
                frame_time = float(np.mean(capture_times))
                source_geometry = {
                    source: (output.image_rotation, output.image_size)
                    for source, output in frame_n_outputs.items()
                    if isinstance(output, CameraNodeOutputMessage)
                }
                if last_source_geometry is not None and source_geometry != last_source_geometry:
                    logger.info(
                        f"RealtimeAggregationNode [{camera_group_id}] camera geometry changed: "
                        f"{last_source_geometry} -> {source_geometry}; resetting live tracking state"
                    )
                    geometry_matcher.reset()
                    calibration_check.reset()
                    board_now.clear()
                    temporal_pipeline.reset()
                    adaptive_reproj_gate.reset()
                    skeleton_set.reset()
                    hand_association.history.clear()
                    hand_states.clear()
                    skeleton_observability_logged.clear()
                last_source_geometry = source_geometry
                # Admit both inference paths here, after the camera results are joined.
                for source, output in frame_n_outputs.items():
                    if isinstance(output, CameraNodeOutputMessage):
                        output.raw_skeleton_observation = output.skeleton_observation
                        output.skeleton_observation = temporal_pipeline.image_observation(
                            camera_id=source, observation=output.skeleton_observation,
                            timestamp_s=output.capture_timestamp_s,
                            confidence_threshold=pipeline_config.camera_node_config.confidence_threshold)

                # ---- Triangulate and process if calibration is valid ----
                matching_observations: dict[str, Observation] = {}
                for source, output in frame_n_outputs.items():
                    if not isinstance(output, CameraNodeOutputMessage):
                        continue
                    for observation in (output.skeleton_observation, output.charuco_observation):
                        if observation is None:
                            continue
                        if source not in matching_observations:
                            matching_observations[source] = Observation(
                                frame_number=observation.frame_number, image_size=observation.image_size,
                                stages=dict(observation.stages),
                            )
                        else:
                            if (matching_observations[source].frame_number != observation.frame_number
                                    or matching_observations[source].image_size != observation.image_size):
                                raise ValueError("Matching detector observations disagree on frame or image dimensions")
                            if set(matching_observations[source].stages).intersection(observation.stages):
                                raise ValueError("Duplicate detector stages in matching observations")
                            matching_observations[source].stages.update(observation.stages)
                board_observations = {source: output.charuco_observation for source, output in frame_n_outputs.items()
                                      if isinstance(output, CameraNodeOutputMessage)}
                board_now.add_frame(frame_number=last_received_frame, observations=board_observations)
                if live_capture is not None:
                    estimate = live_capture.update(frame_number=last_received_frame, observations=board_observations)
                    if estimate is not None:
                        calibration.install_estimate(
                            cameras=estimate.cameras, live_camera_ids=tuple(live_camera_indices))
                        if estimate.moved_far:
                            temporal_pipeline.reset()
                            skeleton_set.reset()
                elif aggregator_config.triangulation_enabled and geometry_matcher.update(
                    observations=matching_observations, config=aggregator_config.camera_matching,
                    elapsed_seconds=time.perf_counter(),
                ):
                    temporal_pipeline.reset()
                    skeleton_set.reset()
                    hand_states.clear()
                    skeleton_observability_logged.clear()
                checks_calibration = live_capture is None and aggregator_config.triangulation_enabled
                if checks_calibration:
                    # Hands alone are not measured: which one is which is not certain from one camera to the next.
                    person_is_measured = detector_type != "mediapipe_hands"
                    calibration_check.update(
                        observations={
                            source: tuple(seen for seen in (
                                output.raw_skeleton_observation if person_is_measured else None, output.charuco_observation,
                            ) if seen is not None)
                            for source, output in frame_n_outputs.items() if isinstance(output, CameraNodeOutputMessage)
                        },
                        minimum_visibility=aggregator_config.camera_matching.minimum_point_visibility,
                        capture_time_s=frame_time,
                    )
                point_channels: list[ChannelValues] = []
                raw_keypoints = ChannelValues.empty(component_names=SPATIAL_COMPONENTS)
                reprojection_diagnostics: list[NamedReprojectionDiagnostics] = []
                filtered_keypoints = ChannelValues.empty(component_names=SPATIAL_COMPONENTS)
                keypoint_status = None
                # One reconstruction per tracked skeleton, filled below. A skeleton that
                # did not hydrate this frame is simply absent.
                reconstructions: dict[str, SkeletonReconstruction] = {}
                hand_observations = ()
                if detector_type == "mediapipe_hands":
                    hands_by_camera = {cam: output.skeleton_observation for cam, output in frame_n_outputs.items()
                                       if isinstance(output, CameraNodeOutputMessage) and output.skeleton_observation is not None}
                    hand_observations = hand_association.update(hands_by_camera, calibration,
                        aggregator_config.triangulation_config, filter_config.max_reprojection_error_px,
                        aggregator_config.triangulation_enabled, single_camera=len(camera_ids) == 1)

                    retained_ids = {track_id for track_id, _ in hand_association.history.values()}
                    hand_states = {key: value for key, value in hand_states.items() if key[0] in retained_ids}

                if (
                    calibration.is_applicable() or len(camera_ids) == 1
                ) and aggregator_config.triangulation_enabled:
                    # Triangulate mediapipe observations
                    skeleton_observations_by_camera = {
                        cam_id: output.skeleton_observation
                        for cam_id, output in frame_n_outputs.items()
                        if isinstance(output, CameraNodeOutputMessage)
                        and output.skeleton_observation is not None
                    }
                    if skeleton_observations_by_camera and detector_type != "mediapipe_hands":
                        t0 = time.perf_counter() if timer is not None else 0.0
                        effective_max_reproj = (
                            adaptive_reproj_gate.effective_cutoff_px(
                                ceiling_px=filter_config.max_reprojection_error_px,
                            )
                            if filter_config.adaptive_reprojection_enabled
                            else filter_config.max_reprojection_error_px
                        )
                        _merge_angulation(
                            angulation=calibration.try_angulate(
                                frame_number=last_received_frame,
                                frame_observations_by_camera=skeleton_observations_by_camera,
                                max_reprojection_error_px=effective_max_reproj,
                                triangulation_config=aggregator_config.triangulation_config,
                            ),
                            into_points=point_channels,
                            into_diagnostics=reprojection_diagnostics,
                        )
                        if timer is not None:
                            timer.record(
                                "skeleton_triangulation",
                                (time.perf_counter() - t0) * 1e3,
                            )

                    # Triangulate charuco observations
                    charuco_observations_by_camera = {
                        cam_id: output.charuco_observation
                        for cam_id, output in frame_n_outputs.items()
                        if isinstance(output, CameraNodeOutputMessage)
                        and output.charuco_observation is not None
                    }
                    if charuco_observations_by_camera:
                        t0 = time.perf_counter() if timer is not None else 0.0
                        _merge_angulation(
                            angulation=calibration.try_angulate(
                                frame_number=last_received_frame,
                                frame_observations_by_camera=charuco_observations_by_camera,
                                max_reprojection_error_px=filter_config.max_reprojection_error_px,
                                triangulation_config=aggregator_config.triangulation_config,
                            ),
                            into_points=point_channels,
                            into_diagnostics=reprojection_diagnostics,
                        )
                        if timer is not None:
                            timer.record(
                                "charuco_triangulation",
                                (time.perf_counter() - t0) * 1e3,
                            )

                    if point_channels:
                        names = tuple(name for channel in point_channels for name in channel.names)
                        values = np.concatenate([channel.data_values for channel in point_channels])
                        present = np.concatenate([channel.entry_present for channel in point_channels])
                        converted = CALIBRATION_TO_RECONSTRUCTION.convert_point(
                            point=Point.from_prevalidated_array(array=values)).array
                        raw_keypoints = ChannelValues(names, converted, present, component_names=SPATIAL_COMPONENTS)

                    filter_result = temporal_pipeline.process(timestamp_s=frame_time, points=raw_keypoints,
                        metric_space=calibration.is_applicable() and len(camera_ids) > 1)
                    filtered_keypoints = filter_result.positions
                    keypoint_status = filter_result.sample_status

                    # ---- Reconstruct each tracked skeleton ----
                    # One pass per skeleton: map -> hydrate -> resolve roll -> fit scale ->
                    # size every segment -> place the centre of mass. A session tracking a
                    # person and a charuco board runs this twice, and nothing below knows
                    # which is which.
                    if skeleton_fitting_enabled:
                        t0 = time.perf_counter() if timer is not None else 0.0
                        inputs = [(bundle, skeleton_set.state_for(bundle), filter_result, None)
                                  for bundle in skeleton_set.bundles if bundle.detector_type != "mediapipe_hands"]
                        for bundle in skeleton_set.bundles:
                            for hand in hand_observations:
                                if hand.model_id != bundle.model_id or hand.xyz is None:
                                    continue
                                key = (hand.track_id, hand.model_id)
                                if key not in hand_states:
                                    states = build_reconstruction_states(
                                        bundles=(bundle,), scale_source_for=streaming_model_scale_source(
                                            window_frames=filter_config.segment_scale_window_frames))
                                    hand_states[key] = (states[bundle.model_id], TemporalPipeline(filter_config))
                                state, hand_filter = hand_states[key]
                                if hand_filter.config != filter_config:
                                    hand_filter.configure(filter_config)
                                points = ChannelValues(bundle.tracker_keypoint_names, hand.xyz,
                                    np.isfinite(hand.xyz).all(axis=1), component_names=SPATIAL_COMPONENTS)
                                result = hand_filter.process(timestamp_s=frame_time, points=points,
                                    metric_space=calibration.is_applicable() and len(camera_ids) > 1)
                                inputs.append((bundle, state, result, hand))
                        for bundle, state, result, hand in inputs:
                            reproj_diags = reprojection_diagnostics if hand is None else ()
                            reproj_stats = (
                                keypoint_reprojection_stats(
                                    point_names=bundle.tracker_keypoint_names,
                                    diagnostics=reproj_diags,
                                )
                                if reproj_diags
                                else None
                            )
                            reconstruction = reconstruct_skeleton(
                                bundle=bundle,
                                state=state,
                                filtered_keypoints=result.positions,
                                compute_center_of_mass=aggregator_config.center_of_mass_enabled,
                                observed_keypoints=result.observed_positions,
                                timestamp_s=frame_time,
                                segment_retention_s=filter_config.segment_retention_s,
                                reprojection_diagnostics=reproj_diags,
                                reprojection_stats=reproj_stats,
                                reprojection_noise_scale_px=adaptive_reproj_gate.noise_scale_px,
                                enable_length_gate=filter_config.anatomical_length_gate_enabled,
                                enable_torso_fallback=filter_config.torso_fallback_enabled,
                                enable_orientation_smoothing=(
                                    filter_config.spatial_smoothing.enabled
                                    and filter_config.orientation_smoothing_enabled
                                ),
                            )
                            if reconstruction is None:
                                continue
                            if (
                                bundle.model_id == "standard_human"
                                and hand is None
                                and reproj_diags
                                and hasattr(reconstruction.rigid_body_residuals, "channel_values")
                            ):
                                res_data = reconstruction.rigid_body_residuals.channel_values.data_values
                                observe_healthy_frame_errors(
                                    gate=adaptive_reproj_gate,
                                    residual=res_data[:, 2],
                                    reference=res_data[:, 1],
                                    point_names=bundle.tracker_keypoint_names,
                                    diagnostics=reproj_diags,
                                    precomputed_stats=reproj_stats,
                                )
                            _fill_extrapolated_center_of_mass(
                                reconstruction=reconstruction,
                                state=state,
                                enabled="extrapolated_center_of_mass"
                                in bundle.skeleton.derived_quantities,
                            )
                            if calibration.is_applicable():
                                reconstruction.reprojected_segment_origins = (
                                    _reproject_segment_origins(
                                        calibration=calibration,
                                        skeleton=bundle.skeleton,
                                        segment_origins=reconstruction.segment_origins,
                                    )
                                )
                            instance_key = bundle.model_id if hand is None else hand.tracker_id
                            reconstructions[instance_key] = reconstruction
                        if timer is not None:
                            timer.record(
                                "skeleton_fitting", (time.perf_counter() - t0) * 1e3
                            )

                        _log_reconstruction_observability(
                            bundles=tuple(b for b in skeleton_set.bundles if b.detector_type != "mediapipe_hands"),
                            reconstructions=reconstructions,
                            already_logged=skeleton_observability_logged,
                        )

                # Convert to Point3d once at the end for the output message
                if timer is not None:
                    timer.record(
                        "full_frame_processing",
                        (time.perf_counter() - t_frame_start) * 1e3,
                    )
                    now = time.perf_counter()
                    if recorded_first_frame:
                        timer.record("loop_time", (now - previous_loop_tik) * 1e3)
                    previous_loop_tik = now
                    recorded_first_frame = True
                    timer.maybe_flush(
                        publication_queue=timing_pub,
                        node_kind="aggregator",
                    )

                # ---- Publish aggregated output ----
                # Every tracked skeleton's reconstruction, keyed by model. Each carries
                # its own fitted lengths (covering EVERY segment — the ones nothing saw
                # are sized by its fitted scale), rotations, joint angles and CoM.
                aggregation_output_pub.put(
                    AggregationNodeOutputMessage(
                        frame_number=last_received_frame,
                        capture_timestamp_s=frame_time,
                        keypoint_status=keypoint_status,
                        hand_observations=hand_observations,
                        raw_keypoints_arrays=raw_keypoints,
                        pipeline_id=ipc.pipeline_id,
                        pipeline_config=pipeline_config,
                        camera_group_id=camera_group_id,
                        camera_node_outputs=frame_n_outputs,
                        keypoints_arrays=filtered_keypoints,
                        reconstructions=reconstructions,
                        reprojection_diagnostics=tuple(reprojection_diagnostics),
                        calibration_bindings=_publishable_calibration_bindings(
                            calibration=calibration,
                            live_camera_indices=live_camera_indices,
                        ),
                        calibration_applicable=calibration.is_applicable(),
                        calibration_capture=live_capture.status() if live_capture is not None else None,
                        calibration_check=calibration_check.latest if checks_calibration else None,
                    ),
                )
                # Mark the slot as full and not-yet-consumed; the consumer
                # (websocket relay via RealtimePipeline.get_latest_aggregator_output)
                # flips these in the opposite order on grab.
                result_consumed_event.clear()
                result_ready_event.set()

        except Exception as e:
            logger.error(
                f"Exception in RealtimeAggregationNode [{camera_group_id}]: {e}",
                exc_info=True,
            )
            ipc.shutdown_pipeline()
            raise
        finally:
            if timing_reporter_stop is not None:
                timing_reporter_stop.set()
            if timing_reporter is not None:
                timing_reporter.join(timeout=2.0)
            geometry_matcher.close()
            calibration_check.close()
            if live_capture is not None:
                # The live view was stopped in the middle of the recording, which itself goes on.
                _save_detections(live_capture=live_capture, publication=detections_saved_pub)
                live_capture.close()
            logger.debug(f"RealtimeAggregationNode [{camera_group_id}] exiting")
