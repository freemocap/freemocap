"""Calibration recording must preserve the live inference worker and its subscriptions."""

import asyncio
import threading
import time
from unittest.mock import AsyncMock, Mock, patch
from concurrent.futures import Future
from inspect import unwrap
from queue import Empty, Queue
from types import SimpleNamespace

import numpy as np
import pytest
from skellycam.core.camera.config.camera_config import CameraConfig
from skellycam.core.camera.config.image_resolution import ImageResolution
from skellycam.core.camera.config.image_rotation_types import RotationTypes
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellycam.core.types.numpy_record_dtypes import FRAME_METADATA_DTYPE
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition
from skellytracker.core.data_primitives.observation import Observation  # noqa: TC002 - evaluated by beartype

from freemocap.core.pipeline.realtime import realtime_skeleton_inference_node as inference_module
from freemocap.core.pipeline.realtime.realtime_pipeline import RealtimePipeline
from freemocap.core.pipeline.realtime.realtime_pipeline_config import RealtimePipelineConfig
from freemocap.core.pipeline.realtime.realtime_skeleton_inference_node import RealtimeSkeletonInferenceNode
from freemocap.core.reconstruction.reference_transform import ReferenceTransform
from freemocap.core.tasks.calibration.calibration_task_config import PosthocCalibrationPipelineConfig
from freemocap.core.tasks.mocap.realtime_filtering.realtime_filter_config import RealtimeFilterConfig
from freemocap.core.tasks.calibration.shared.board_on_ground import BoardOnGround
from freemocap.core.tasks.calibration.shared.loaded_calibration import LoadedCalibration
from freemocap.pubsub.pubsub_topics import (
    CalibrationDetectionsSavedMessage,
    CalibrationRecordingStateTopic,
    GroundPlaneSetMessage,
    PipelineConfigUpdateMessage,
    PipelineConfigUpdateTopic,
    ProcessFrameNumberMessage,
    SetGroundPlaneTopic,
    SkeletonInferenceResultMessage,
)


def make_pipeline(*, node: Mock | None) -> RealtimePipeline:
    pipeline = object.__new__(RealtimePipeline)
    pipeline.id = 'live'
    pipeline.camera_group = Mock(id='group', camera_ids=['selected', 'excluded'], error=None, configs={
        'selected': CameraConfig(camera_id='selected', resolution=ImageResolution(width=1280, height=720),
                                 rotation=RotationTypes.CLOCKWISE_90),
        'excluded': CameraConfig(camera_id='excluded')})
    pipeline.config = RealtimePipelineConfig()
    pipeline.camera_nodes = {'selected': Mock()}
    pipeline.aggregation_node = Mock(is_alive=True)
    pipeline.skeleton_inference_node = node
    pipeline.started = True
    pipeline.ipc = Mock()
    pipeline.pubsub = Mock()
    pipeline.pubsub.get_subscription.return_value = Queue()
    pipeline.worker_registry = Mock()
    pipeline.inference_service = Mock()
    pipeline._config_lock = threading.RLock()
    pipeline._ground_plane_lock = asyncio.Lock()
    return pipeline


def test_live_tracking_of_some_cameras_does_not_cover_a_calibration_of_all() -> None:
    pipeline = make_pipeline(node=None)
    assert pipeline.covers(['selected'])
    assert not pipeline.covers(None)
    assert not pipeline.covers(['selected', 'excluded'])


def published(pipeline: RealtimePipeline, topic: type) -> list:
    return [call.args[1] if len(call.args) > 1 else call.kwargs['message'] for call in pipeline.pubsub.publish.call_args_list
            if (call.args[0] if call.args else call.kwargs['topic_type']) is topic]


RECORDING = RecordingInfo(recording_directory='/tmp/recordings', recording_name='calibration')
SEVEN_BY_FIVE = PosthocCalibrationPipelineConfig(
    board_mode='explicit', charuco_board=CharucoBoardDefinition(squares_x=7, squares_y=5, square_length_mm=61.0),
    alignment_method='charuco')


def test_a_capture_tracks_only_the_board_in_every_frame() -> None:
    pipeline = make_pipeline(node=Mock(is_alive=True))
    before = pipeline.config
    pipeline.begin_calibration_capture(recording_info=RECORDING, config=SEVEN_BY_FIVE)
    assert pipeline.settings == before, "a window opened now has to get the user's settings, not the board-only ones"
    camera, aggregator = pipeline.config.camera_node_config, pipeline.config.aggregator_config
    assert not camera.skeleton_tracking_enabled and camera.charuco_tracking_enabled and camera.charuco_every_frame
    assert camera.charuco_board == SEVEN_BY_FIVE.charuco_board
    assert camera.charuco_tracker_config.stages[0].keypoint_detectors[0].board == SEVEN_BY_FIVE.charuco_board
    assert aggregator.triangulation_enabled and aggregator.skeleton_fitting_enabled
    # One moved camera must show up in the error instead of being dropped from the triangulation.
    assert not aggregator.triangulation_config.use_outlier_rejection
    assert before.camera_node_config.skeleton_tracking_enabled and not before.camera_node_config.charuco_every_frame
    # The settings have to arrive before the recording does.
    assert [call.kwargs.get('topic_type') or call.args[0] for call in pipeline.pubsub.publish.call_args_list] == [
        PipelineConfigUpdateTopic, CalibrationRecordingStateTopic]
    message = published(pipeline, CalibrationRecordingStateTopic)[0]
    assert message.is_active and message.align_to_ground_plane and message.recording_info is RECORDING
    assert message.image_sizes == {'selected': (720, 1280)}


async def test_the_calibration_view_tracks_only_the_board_before_and_after_a_recording() -> None:
    pipeline = make_pipeline(node=Mock(is_alive=True))
    chosen = pipeline.config
    pipeline.update_config(chosen, board_only=True)
    assert pipeline.settings == chosen and not pipeline.config.camera_node_config.skeleton_tracking_enabled
    pipeline.begin_calibration_capture(recording_info=RECORDING, config=SEVEN_BY_FIVE)
    await pipeline.finish_calibration_capture(recording_info=RECORDING, keep_detections=False)
    assert pipeline.settings == chosen and not pipeline.config.camera_node_config.skeleton_tracking_enabled
    assert pipeline.config.camera_node_config.charuco_board == chosen.camera_node_config.charuco_board
    pipeline.update_config(chosen, board_only=False)
    assert pipeline.config == chosen


async def test_settings_changed_during_a_recording_apply_after_it_too() -> None:
    pipeline = make_pipeline(node=Mock(is_alive=True))
    pipeline.begin_calibration_capture(recording_info=RECORDING, config=SEVEN_BY_FIVE)
    smoother = pipeline.settings.model_copy(deep=True)
    smoother.aggregator_config.realtime_filter_config = RealtimeFilterConfig(gap_duration_s=0.6)
    pipeline.update_config(smoother)
    assert pipeline.config.camera_node_config.charuco_board == SEVEN_BY_FIVE.charuco_board
    assert pipeline.config.aggregator_config.realtime_filter_config.gap_duration_s == 0.6
    await pipeline.finish_calibration_capture(recording_info=RECORDING, keep_detections=False)
    assert pipeline.config == smoother


def test_auto_starts_from_the_board_of_the_live_view_and_the_measured_square() -> None:
    pipeline = make_pipeline(node=None)
    pipeline.config = RealtimePipelineConfig(camera_node_config={
        'charuco_board': CharucoBoardDefinition(squares_x=7, squares_y=5, square_length_mm=58.0)})
    auto = PosthocCalibrationPipelineConfig(charuco_board={'squares_x': 5, 'squares_y': 3, 'square_length_mm': 60.5})
    pipeline.begin_calibration_capture(recording_info=RECORDING, config=auto)
    camera = pipeline.config.camera_node_config
    assert camera.charuco_board_mode == 'auto'
    assert (camera.charuco_board.squares_x, camera.charuco_board.square_length_mm) == (7, 60.5)


async def test_finishing_waits_for_the_detections_and_goes_back(monkeypatch: pytest.MonkeyPatch) -> None:
    node = Mock(is_alive=True)
    pipeline = make_pipeline(node=node)
    before = pipeline.config
    with patch.object(RealtimeSkeletonInferenceNode, 'create', autospec=True) as create:
        for _ in range(3):
            pipeline.begin_calibration_capture(recording_info=RECORDING, config=SEVEN_BY_FIVE)
            saved = pipeline.pubsub.get_subscription.return_value
            saved.put(CalibrationDetectionsSavedMessage(recording_uuid='an earlier one', board=None))
            finishing = asyncio.create_task(pipeline.finish_calibration_capture(recording_info=RECORDING))
            await asyncio.sleep(0.05)
            assert not finishing.done() and not pipeline.config.camera_node_config.skeleton_tracking_enabled
            saved.put(CalibrationDetectionsSavedMessage(
                recording_uuid=RECORDING.recording_uuid, board=SEVEN_BY_FIVE.charuco_board))
            assert await finishing == SEVEN_BY_FIVE.charuco_board
            assert pipeline.config == before and pipeline.skeleton_inference_node is node
        create.assert_not_called()
    node.shutdown.assert_not_called()
    pipeline.pubsub.get_subscription.assert_called_once()
    assert published(pipeline, CalibrationRecordingStateTopic)[-1].is_active is False
    assert await pipeline.finish_calibration_capture(recording_info=RECORDING) is None


@pytest.mark.parametrize('stopped', [False, True], ids=['too slow', 'pipeline stopped'])
async def test_a_live_view_that_never_answers_does_not_hold_up_the_calibration(stopped: bool) -> None:
    pipeline = make_pipeline(node=Mock(is_alive=True))
    pipeline.begin_calibration_capture(recording_info=RECORDING, config=SEVEN_BY_FIVE)
    if stopped:
        pipeline.aggregation_node.is_alive = False
    started = time.perf_counter()
    assert await pipeline.finish_calibration_capture(recording_info=RECORDING, timeout_s=0.2) is None
    assert time.perf_counter() - started < 1.0
    assert pipeline.config.camera_node_config.skeleton_tracking_enabled


def test_the_board_a_camera_recognized_replaces_auto() -> None:
    pipeline = make_pipeline(node=None)
    pipeline.config = RealtimePipelineConfig(camera_node_config={
        'skeleton_tracking_enabled': False, 'charuco_board_mode': 'auto',
        'charuco_board': {'squares_x': 5, 'squares_y': 3, 'square_length_mm': 60.5}})
    pipeline.use_recognized_board(CharucoBoardDefinition.create_test_data_7x5())
    camera = pipeline.config.camera_node_config
    assert (camera.charuco_board_mode, camera.charuco_board.squares_x, camera.charuco_board.square_length_mm) == (
        'explicit', 7, 60.5)
    assert camera.charuco_tracker_config.stages[0].keypoint_detectors[0].board == camera.charuco_board
    pipeline.pubsub.publish.assert_called_once()
    # The other cameras recognize it a moment later.
    pipeline.use_recognized_board(CharucoBoardDefinition.create_letter_size_5x3())
    pipeline.pubsub.publish.assert_called_once()
    assert pipeline.config.camera_node_config.charuco_board.squares_x == 7


def test_missing_worker_is_created_with_shared_service_before_enable_is_published() -> None:
    pipeline = make_pipeline(node=None)
    node = Mock(is_alive=True)
    with patch.object(RealtimeSkeletonInferenceNode, 'create', autospec=True, return_value=node) as create:
        pipeline.update_config(new_config=pipeline.config)
    assert create.call_args.kwargs['inference_service'] is pipeline.inference_service
    assert create.call_args.kwargs['camera_ids'] == ['selected']
    node.start.assert_called_once()
    assert pipeline.skeleton_inference_node is node
    pipeline.pubsub.publish.assert_called_once()


async def test_a_failed_return_keeps_the_settings_to_return_to() -> None:
    pipeline = make_pipeline(node=None)
    before = pipeline.config
    pipeline.begin_calibration_capture(recording_info=RECORDING, config=SEVEN_BY_FIVE)
    pipeline.pubsub.publish.reset_mock()
    with patch.object(RealtimeSkeletonInferenceNode, 'create', autospec=True, side_effect=RuntimeError('inference unavailable')):
        with pytest.raises(RuntimeError, match='inference unavailable'):
            await pipeline.finish_calibration_capture(recording_info=RECORDING, timeout_s=0.1)
    assert not pipeline.config.camera_node_config.skeleton_tracking_enabled
    assert published(pipeline, PipelineConfigUpdateTopic) == []
    pipeline.skeleton_inference_node = Mock(is_alive=True)
    pipeline.begin_calibration_capture(recording_info=RECORDING, config=SEVEN_BY_FIVE)
    await pipeline.finish_calibration_capture(recording_info=RECORDING, timeout_s=0.1)
    assert pipeline.config == before


def test_inference_loop_skips_paused_frames_and_resumes_without_reregistering() -> None:
    config = RealtimePipelineConfig(log_pipeline_times=False)
    paused = config.model_copy(update={'camera_node_config': config.camera_node_config.model_copy(
        update={'skeleton_tracking_enabled': False},
    )})
    updates: Queue[PipelineConfigUpdateMessage] = Queue()
    outputs: Queue[SkeletonInferenceResultMessage] = Queue()
    shutdown = SimpleNamespace(value=False)
    frame_number = 0

    class SteppingFrameQueue(Queue):
        def get(self, block: bool = True, timeout: float | None = None):
            if not block:
                raise Empty
            nonlocal frame_number
            frame_number += 1
            if frame_number > 3:
                shutdown.value = True
                raise Empty
            updates.put(PipelineConfigUpdateMessage(pipeline_config=paused if frame_number == 2 else config))
            return ProcessFrameNumberMessage(frame_number=frame_number)

    frames: Queue[ProcessFrameNumberMessage] = SteppingFrameQueue()

    future: Future[dict[str, Observation]] = Future()
    future.set_result({})
    client = Mock(failure=None)
    client.submit.return_value = future
    service = Mock()
    service.register.return_value = client

    def read_frames(*, frame_recarrays, requested_frame_number, **kwargs):
        record = np.zeros(1, dtype=[('frame_metadata', FRAME_METADATA_DTYPE)]).view(np.recarray)
        record.frame_metadata.timestamps.pre_frame_grab_ns = requested_frame_number * 100_000_000
        record.frame_metadata.timestamps.post_frame_grab_ns = requested_frame_number * 100_000_000 + 2_000_000
        frame_recarrays['selected'] = record
        return [np.zeros((2, 2, 3), dtype=np.uint8)], ['selected']

    with (
        patch.object(inference_module.CameraGroupSharedMemory, 'recreate', return_value=Mock(valid=True)),
        patch.object(inference_module.CameraSharedMemoryRingBuffer, 'recreate', return_value=Mock(spec=inference_module.CameraSharedMemoryRingBuffer)),
        patch.object(inference_module, 'InferenceRegistration'),
        patch.object(inference_module, 'tracker_session_requests', return_value=()),
        patch.object(inference_module, '_read_frames', side_effect=read_frames) as read,
    ):
        unwrap(RealtimeSkeletonInferenceNode._run)(
            camera_group_id='group', camera_ids=['selected'], pipeline_config=config,
            ipc=Mock(should_continue=True, pipeline_id='live'), shutdown_self_flag=shutdown,
            camera_group_shm_dto=Mock(camera_shm_dtos={'selected': Mock()}),
            process_frame_number_sub=frames, pipeline_config_sub=updates,
            skeleton_result_pub=outputs, timing_pub=Mock(), inference_service=service,
        )
    assert [call.kwargs['requested_frame_number'] for call in read.call_args_list] == [1, 3]
    assert [call.args[0].frame_number for call in client.submit.call_args_list] == [1, 3]
    assert [call.args[0].timestamp_ms for call in client.submit.call_args_list] == [101, 301]
    assert [outputs.get_nowait().frame_number for _ in range(3)] == [1, 2, 3]
    service.register.assert_called_once()
    client.close.assert_called_once()


ON_THE_GROUND = BoardOnGround(squares_x=5, squares_y=3, corners_px={'selected': ((1.0, 2.0), None)})


def answering(pipeline: RealtimePipeline, **answer: object) -> None:
    """Let the aggregator answer the next click, after an answer to somebody else."""
    answers = pipeline.pubsub.get_subscription.return_value

    def publish(topic: type, message: object) -> None:
        if topic is SetGroundPlaneTopic:
            answers.put(GroundPlaneSetMessage(request_id='an earlier one', error='not for you'))
            answers.put(GroundPlaneSetMessage(request_id=message.request_id, **answer))

    pipeline.pubsub.publish.side_effect = lambda *args, **kwargs: publish(*args) if args else None


async def test_the_ground_plane_that_was_set_goes_along_with_the_next_recording() -> None:
    pipeline = make_pipeline(node=Mock(is_alive=True))
    pipeline.update_config(pipeline.config, board_only=True)
    answering(pipeline, board_on_ground=ON_THE_GROUND, kept_calibration='it does not fit')
    assert (await pipeline.set_ground_plane()).kept_calibration == 'it does not fit'
    pipeline.begin_calibration_capture(recording_info=RECORDING, config=SEVEN_BY_FIVE)
    assert published(pipeline, CalibrationRecordingStateTopic)[-1].board_on_ground == ON_THE_GROUND
    await pipeline.finish_calibration_capture(recording_info=RECORDING, keep_detections=False)
    assert pipeline.board_on_ground == ON_THE_GROUND, 'the same is good for recording once more'
    pipeline.update_config(pipeline.settings, board_only=False)
    assert pipeline.board_on_ground is None, 'the cameras may be moved once the calibration view is closed'


async def test_the_manual_offset_ends_with_the_ground_plane_it_was_meant_for() -> None:
    pipeline = make_pipeline(node=None)
    settings = pipeline.config.model_copy(deep=True)
    settings.aggregator_config.reference_transform = ReferenceTransform(matrix=(1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1))
    pipeline.update_config(settings, board_only=True)
    answering(pipeline, board_on_ground=ON_THE_GROUND)
    await pipeline.set_ground_plane()
    assert pipeline.settings.aggregator_config.reference_transform is not None, 'no calibration was changed'
    answering(pipeline, board_on_ground=ON_THE_GROUND, calibration=Mock(spec=LoadedCalibration))
    await pipeline.set_ground_plane()
    assert pipeline.settings.aggregator_config.reference_transform is None
    assert pipeline.config.aggregator_config.reference_transform is None and pipeline.tracking.board_only


async def test_a_board_nobody_sees_leaves_the_ground_plane_as_it_was() -> None:
    pipeline = make_pipeline(node=None)
    pipeline.board_on_ground = ON_THE_GROUND
    answering(pipeline, error='Fewer than two cameras see the board.')
    with pytest.raises(ValueError, match='two cameras'):
        await pipeline.set_ground_plane()
    assert pipeline.board_on_ground == ON_THE_GROUND


async def test_turning_a_camera_image_makes_the_pixels_worthless() -> None:
    pipeline = make_pipeline(node=None)
    pipeline.board_on_ground = ON_THE_GROUND
    pipeline.camera_group.update_camera_settings = AsyncMock(return_value={})
    await pipeline.update_camera_configs({})
    assert pipeline.board_on_ground is None
