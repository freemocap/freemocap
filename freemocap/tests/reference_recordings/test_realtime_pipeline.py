"""Deterministic video replay through core's real realtime processing workers.

Capture is replaced at shared-memory input; this is not a SkellyCam capture or
wall-clock throughput test. Selected temporal defaults run on both inference
paths, with live changes that must preserve workers and source timestamps.
"""

import multiprocessing
import re
from multiprocessing import shared_memory

import numpy as np
import pytest
from freemocap.core.tasks.calibration.shared import calibration_paths
from skellycam.core.ipc.process_management.managed_worker import WorkerMode
from skellycam.core.ipc.process_management.worker_registry import WorkerRegistry
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.pipeline.inference_service import InferenceService
from freemocap.core.tasks.mocap.realtime_filtering.realtime_filter_config import RealtimeFilterConfig, OneEuroConfig
from freemocap.core.pipeline.realtime.camera_node_config import CameraNodeConfig
from freemocap.core.pipeline.realtime.capture_group import CaptureGroup
from freemocap.core.pipeline.realtime.realtime_aggregator_node_config import RealtimeAggregatorNodeConfig
from freemocap.core.pipeline.realtime.realtime_pipeline_config import RealtimePipelineConfig
from freemocap.core.pipeline.realtime.realtime_pipeline_manager import RealtimePipelineManager
from freemocap.core.skeletons.charuco_board_skeleton import CHARUCO_BOARD_MODEL_ID
from freemocap.core.skeletons.standard_human_skeleton import STANDARD_HUMAN_MODEL_ID
from freemocap.core.tasks.calibration.shared.calibration_paths import find_recording_calibration
from freemocap.tests.pipelines.mocks.mock_camera_group import MockCameraGroup
from freemocap.tests.pipelines.mocks.realtime_driver import drive_realtime_lockstep
from freemocap.tests.recording_datasets import TEST_DATA, SAMPLE_DATA, synchronized_video_directory
from freemocap.tests.test_tensor_pipeline_integration import reference_structure
from freemocap.tools.datasets.preparation import file_digest


def shared_memory_names(group):
    names = []
    for camera in group.shm.to_dto().camera_shm_dtos.values():
        for element in (camera.ring_shm_dto, camera.last_written_index_shm_dto, camera.last_read_index_shm_dto):
            names.extend((element.shm_name, element.shm_valid_name, element.first_written_shm_name))
    return names


@pytest.mark.e2e
@pytest.mark.slow
@pytest.mark.parametrize('centralized', [True, False], ids=['centralized', 'per-camera'])
def test_provider_switch_reuses_capture_and_releases_sessions(replay_reference, centralized, caplog):
    """Exercise an actual CPU-to-CUDA selection change through running workers."""
    import onnxruntime
    if 'CUDAExecutionProvider' not in onnxruntime.get_available_providers():
        pytest.skip('CPU-to-CUDA replay needs a CUDA runtime')
    calibration = find_recording_calibration(recording_folder=replay_reference.full_path)
    config = RealtimePipelineConfig(
        camera_node_config=CameraNodeConfig(worker_mode=WorkerMode.THREAD,
            charuco_tracking_enabled=False, skeleton_tracking_enabled=True),
        aggregator_config=RealtimeAggregatorNodeConfig(calibration_toml_path=str(calibration),
            skeleton_fitting_enabled=False),
        skeleton_inference_node_config={'execution_provider': 'cpu'},
        use_centralized_inference=centralized, log_pipeline_times=False,
    )
    flag = multiprocessing.Value('b', False)
    registry = WorkerRegistry(global_kill_flag=flag, worker_mode=WorkerMode.THREAD)
    service = InferenceService(worker_registry=registry)
    manager = RealtimePipelineManager(worker_registry=registry, inference_service=service)
    group = capture = None
    names = []
    try:
        registry.start_heartbeat()
        group = MockCameraGroup.create(synchronized_videos_dir=synchronized_video_directory(replay_reference.full_path),
                                       global_kill_flag=flag)
        names = shared_memory_names(group)
        service.start()
        capture = CaptureGroup(group, flag)
        pipeline = manager.create_pipeline(camera_group=capture, pipeline_config=config)
        original_cameras = tuple(pipeline.camera_nodes.values())
        original_inference = pipeline.skeleton_inference_node
        original_subscribers = {topic: len(value.subscriptions) for topic, value in pipeline.pubsub.topics.items()}

        def switch_provider(frame_index, active_pipeline):
            if frame_index == 6:
                if centralized:
                    assert all(model['applied_providers'] == ('CPUExecutionProvider',)
                               for client in service.provider_status() for model in client['models'])
                updated = active_pipeline.config.model_copy(deep=True)
                updated.skeleton_inference_node_config.execution_provider = 'cuda'
                active_pipeline.update_config(updated)

        result = drive_realtime_lockstep(pipeline=pipeline, mock_group=group, num_frames=12,
                                        per_frame_timeout=120.0, before_frame=switch_provider)
        assert result.frames_processed == 12
        assert tuple(pipeline.camera_nodes.values()) == original_cameras
        assert pipeline.failure is None
        assert {topic: len(value.subscriptions) for topic, value in pipeline.pubsub.topics.items()} == original_subscribers
        # Live capture intentionally continues without a skeleton when native
        # warmup exceeds its bounded wait. Require tracking on both sides of
        # the switch without treating that transition fallback as data loss.
        for phase, frame in (('before switch', result.outputs[5]), ('after switch', result.outputs[-1])):
            missing = [camera_id for camera_id, output in frame.camera_node_outputs.items()
                       if output.skeleton_observation is None]
            assert not missing, f'{phase}, frame {frame.frame_number}: missing tracking for {missing}'
        missing_frames = {frame.frame_number for frame in result.outputs
                          if any(output.skeleton_observation is None
                                 for output in frame.camera_node_outputs.values())}
        timeout_frames = set()
        for record in caplog.records:
            if record.name == 'freemocap.core.pipeline.realtime.realtime_aggregator_node':
                match = re.search(r'Skeleton inference worker missed the 2\.0s deadline for frame (\d+)', record.getMessage())
                if match:
                    timeout_frames.add(int(match.group(1)))
        assert missing_frames <= timeout_frames, 'Missing tracking must have an explicit bounded-wait fallback'
        for frame in result.outputs:
            if frame.frame_number in missing_frames:
                assert all(output.raw_skeleton_observation is None
                           for output in frame.camera_node_outputs.values())
        if centralized:
            assert pipeline.skeleton_inference_node is not original_inference
            statuses = service.provider_status()
            assert len(statuses) == 1 and statuses[0]['models']
            assert all(model['requested_provider'] == 'cuda' and 'CUDAExecutionProvider' in model['applied_providers']
                       for model in statuses[0]['models'])
    finally:
        try:
            manager.shutdown()
        finally:
            try:
                service.close()
            finally:
                registry.shutdown_all()
                if capture is not None:
                    capture.close_transport()
                if group is not None:
                    group.close()
        assert not registry.alive_workers
        for name in names:
            try:
                leaked = shared_memory.SharedMemory(name=name)
            except FileNotFoundError:
                continue
            leaked.close()
            pytest.fail(f'Shared memory survived provider switch: {name}')


@pytest.fixture(scope='module', params=[TEST_DATA, SAMPLE_DATA], ids=['test-data', 'sample-data'])
def replay_reference(request):
    """Replay needs validated numerical data and video, not a Blender export."""
    structure = reference_structure(request.param)
    paths = [structure.data_parquet_path, *structure.full_path.glob('*calibration*.toml')]
    original_hashes = {path: file_digest(path) for path in paths}
    yield structure
    assert {path: file_digest(path) for path in paths} == original_hashes


@pytest.mark.e2e
@pytest.mark.slow
@pytest.mark.parametrize("human_enabled", [False, True], ids=["charuco", "charuco-and-human"])
@pytest.mark.parametrize("use_default_calibration", [False, True], ids=["explicit-calibration", "latest-calibration"])
@pytest.mark.parametrize('centralized', [True, False], ids=['centralized', 'per-camera'])
def test_realtime_replay_preserves_frames_and_reconstructs(replay_reference, human_enabled, use_default_calibration, centralized, monkeypatch, preset="rtmpose"):
    calibration = find_recording_calibration(recording_folder=replay_reference.full_path)
    assert calibration is not None
    monkeypatch.setattr(calibration_paths, 'get_last_successful_calibration_toml_path', lambda: calibration)
    config = RealtimePipelineConfig(
        camera_node_config=CameraNodeConfig(
            detector_type=preset,
            worker_mode=WorkerMode.THREAD, charuco_board=CharucoBoardDefinition.create_test_data_7x5(),
            charuco_tracking_enabled=True, skeleton_tracking_enabled=human_enabled,
        ),
        aggregator_config=RealtimeAggregatorNodeConfig(
            calibration_toml_path=None if use_default_calibration else str(calibration), triangulation_enabled=True,
            skeleton_fitting_enabled=True, center_of_mass_enabled=human_enabled, realtime_filter_config=RealtimeFilterConfig(),
        ),
        use_centralized_inference=centralized, log_pipeline_times=False,
    )
    flag = multiprocessing.Value("b", False)
    registry = WorkerRegistry(global_kill_flag=flag, worker_mode=WorkerMode.THREAD)
    service = InferenceService(worker_registry=registry)
    manager = RealtimePipelineManager(worker_registry=registry, inference_service=service)
    group = None
    capture = None
    names = []
    try:
        registry.start_heartbeat()
        group = MockCameraGroup.create(
            synchronized_videos_dir=synchronized_video_directory(replay_reference.full_path),
            global_kill_flag=flag,
        )
        names = shared_memory_names(group)
        frame_count = group.frame_count
        assert frame_count > 65, 'Replay must include the live filter update'
        service.start()
        capture = CaptureGroup(group, flag)
        pipeline = manager.create_pipeline(camera_group=capture, pipeline_config=config)
        original_nodes = tuple(pipeline.camera_nodes.values()) + (pipeline.aggregation_node, pipeline.skeleton_inference_node)
        updated_filter = RealtimeFilterConfig(image_smoothing=OneEuroConfig(beta=.03), gap_duration_s=.5)
        def change_filters(frame_index, active_pipeline):
            if frame_index == 55:
                updated = active_pipeline.config.model_copy(deep=True)
                updated.aggregator_config.realtime_filter_config = updated_filter
                active_pipeline.update_config(updated)
        driven = drive_realtime_lockstep(pipeline=pipeline, mock_group=group,
                                        num_frames=frame_count, per_frame_timeout=120.0,
                                        startup_timeout=600.0, before_frame=change_filters)
        assert original_nodes == tuple(pipeline.camera_nodes.values()) + (pipeline.aggregation_node, pipeline.skeleton_inference_node)
        assert driven.outputs[40].pipeline_config.aggregator_config.realtime_filter_config == RealtimeFilterConfig()
        assert driven.outputs[65].pipeline_config.aggregator_config.realtime_filter_config == updated_filter
        capture_times = np.array([output.capture_timestamp_s for output in driven.outputs])
        np.testing.assert_allclose(np.diff(capture_times), np.diff(group.recording_timing.synchronized.timestamps_s), atol=2e-8, rtol=0)
        assert all(output.keypoint_status is not None for output in driven.outputs)
        if human_enabled:
            assert any(output.raw_skeleton_observation is not None and output.raw_skeleton_observation is not output.skeleton_observation
                for frame in driven.outputs[65:] for output in frame.camera_node_outputs.values())
        assert [output.frame_number for output in driven.outputs] == list(range(frame_count))
        assert driven.frames_written == driven.frames_processed == frame_count
        assert pipeline.failure is None
        assert all(output.pipeline_id == pipeline.id for output in driven.outputs)
        assert all(set(output.camera_node_outputs) == set(group.camera_ids) for output in driven.outputs)
        assert all(output.calibration_applicable for output in driven.outputs)
        # The cameras stood where this calibration has them.
        checks = [output.calibration_check for output in driven.outputs if output.calibration_check is not None]
        assert not any(check.is_high for check in checks), max(check.reprojection_error_px for check in checks)
        # Hands alone are not measured, and a board only while it is held still.
        assert checks or not human_enabled or preset == "mediapipe_hands"
        assert all(camera.frame_number == output.frame_number for output in driven.outputs
                   for camera in output.camera_node_outputs.values())
        expected_models = [CHARUCO_BOARD_MODEL_ID]
        if human_enabled and preset == "mediapipe_hands":
            from freemocap.core.skeletons.tracked_skeleton_set import build_tracked_skeletons
            from freemocap.core.streaming.message_composer import compose_messages
            from freemocap.core.streaming.producers.producer_contexts import FrameContext, StreamContext
            compositor = compose_messages(StreamContext(
                skeletons=build_tracked_skeletons(camera_node_config=config.camera_node_config),
                camera_ids=tuple(group.camera_ids), pipeline_live=True))
            solved = set()
            for output in driven.outputs:
                frame = compositor.compose_frame_message(FrameContext(frame_number=output.frame_number,
                    timestamp=output.capture_timestamp_s, aggregator_output=output))
                for hand in output.hand_observations:
                    fit = output.reconstructions.get(hand.tracker_id)
                    if fit is None or not fit.segment_origins:
                        continue
                    instance = next(i for i in frame.instances
                                    if i.model_id == hand.model_id and i.instance_id == hand.track_id)
                    blocks = {block.kind: block for block in instance.channels}
                    for kind in ("SEGMENT_ORIGINS", "ROTATIONS_WORLD", "LANDMARKS_3D"):
                        assert np.isfinite(np.frombuffer(blocks[kind].data, dtype="<f4")).any()
                    solved.add(instance.model_id)
            assert solved == {"left_hand", "right_hand"}
        elif human_enabled:
            expected_models.append(STANDARD_HUMAN_MODEL_ID)
        else:
            assert all(STANDARD_HUMAN_MODEL_ID not in output.reconstructions for output in driven.outputs)
        for model_id in expected_models:
            reconstructed = [output.reconstructions[model_id] for output in driven.outputs
                             if model_id in output.reconstructions]
            assert reconstructed, f"No reconstruction for {model_id}"
            assert any(np.isfinite(point).all() for item in reconstructed for point in item.landmarks.values()), model_id
            rotations = [q for item in reconstructed for q in item.segment_rotations_world.values()
                         if np.isfinite(q).all()]
            assert rotations, f"No finite orientations for {model_id}"
            np.testing.assert_allclose(np.linalg.norm(rotations, axis=1), 1.0, atol=1e-6)
            assert any(item.fitted_scale_mm is not None and np.isfinite(item.fitted_scale_mm)
                       and item.fitted_scale_mm > 0 for item in reconstructed), model_id
    finally:
        try:
            manager.shutdown()
        finally:
            try:
                service.close()
            finally:
                try:
                    registry.shutdown_all()
                finally:
                    if capture is not None:
                        capture.close_transport()
                    if group is not None:
                        group.close()
        assert not registry.alive_workers, "Realtime workers survived shutdown"
        for name in names:
            try:
                leaked = shared_memory.SharedMemory(name=name)
            except FileNotFoundError:
                continue
            leaked.close()
            pytest.fail(f"Shared memory survived shutdown: {name}")


@pytest.mark.e2e
@pytest.mark.slow
@pytest.mark.parametrize('centralized', [True, False], ids=['centralized', 'per-camera'])
def test_combined_tracker_realtime_replay(replay_reference, centralized, monkeypatch):
    """Exercise the complete combined tracker recording on both live implementations."""
    test_realtime_replay_preserves_frames_and_reconstructs(
        replay_reference, True, False, centralized, monkeypatch, preset="rtmw_mediapipe_hands")

@pytest.mark.e2e
@pytest.mark.slow
@pytest.mark.parametrize("centralized", [True, False], ids=["centralized", "per-camera"])
def test_hands_only_realtime_reconstruction(replay_reference, centralized, monkeypatch):
    test_realtime_replay_preserves_frames_and_reconstructs(
        replay_reference, True, False, centralized, monkeypatch, preset="mediapipe_hands")


@pytest.mark.e2e
@pytest.mark.slow
def test_realtime_replay_with_process_workers():
    """Exercise production WorkerMode.PROCESS spawned CameraNode and AggregatorNode workers."""
    structure = reference_structure(TEST_DATA)
    calibration = find_recording_calibration(recording_folder=structure.full_path)
    assert calibration is not None
    config = RealtimePipelineConfig(
        camera_node_config=CameraNodeConfig(
            detector_type="rtmpose",
            worker_mode=WorkerMode.PROCESS,
            charuco_board=CharucoBoardDefinition.create_test_data_7x5(),
            charuco_tracking_enabled=True,
            skeleton_tracking_enabled=True,
        ),
        aggregator_config=RealtimeAggregatorNodeConfig(
            calibration_toml_path=str(calibration),
            triangulation_enabled=True,
            skeleton_fitting_enabled=True,
            center_of_mass_enabled=True,
            realtime_filter_config=RealtimeFilterConfig(),
        ),
        use_centralized_inference=True,
        log_pipeline_times=False,
    )
    flag = multiprocessing.Value("b", False)
    registry = WorkerRegistry(global_kill_flag=flag, worker_mode=WorkerMode.PROCESS)
    service = InferenceService(worker_registry=registry)
    manager = RealtimePipelineManager(worker_registry=registry, inference_service=service)
    group = None
    capture = None
    names = []
    try:
        registry.start_heartbeat()
        group = MockCameraGroup.create(
            synchronized_videos_dir=synchronized_video_directory(structure.full_path),
            global_kill_flag=flag,
        )
        names = shared_memory_names(group)
        frame_count = group.frame_count
        service.start()
        capture = CaptureGroup(group, flag)
        pipeline = manager.create_pipeline(camera_group=capture, pipeline_config=config)
        driven = drive_realtime_lockstep(
            pipeline=pipeline,
            mock_group=group,
            num_frames=frame_count,
            per_frame_timeout=120.0,
            startup_timeout=600.0,
        )
        assert driven.frames_written == driven.frames_processed == frame_count
        assert pipeline.failure is None
        for model_id in (CHARUCO_BOARD_MODEL_ID, STANDARD_HUMAN_MODEL_ID):
            reconstructed = [
                output.reconstructions[model_id]
                for output in driven.outputs
                if model_id in output.reconstructions
            ]
            assert reconstructed, f"No reconstruction for {model_id} under WorkerMode.PROCESS"
            assert any(
                np.isfinite(point).all()
                for item in reconstructed
                for point in item.landmarks.values()
            ), model_id
            assert any(
                item.fitted_scale_mm is not None
                and np.isfinite(item.fitted_scale_mm)
                and item.fitted_scale_mm > 0
                for item in reconstructed
            ), model_id
    finally:
        try:
            manager.shutdown()
        finally:
            try:
                service.close()
            finally:
                try:
                    registry.shutdown_all()
                finally:
                    if capture is not None:
                        capture.close_transport()
                    if group is not None:
                        group.close()
        assert not registry.alive_workers, "Process workers survived shutdown"
        for name in names:
            try:
                leaked = shared_memory.SharedMemory(name=name)
            except FileNotFoundError:
                continue
            leaked.close()
            pytest.fail(f"Shared memory survived process-worker shutdown: {name}")
