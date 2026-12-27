"""
WebSocket server — the per-connection supervisor of the self-describing message
stream.

Thin supervisor for one WebSocket connection: composes the message send path
(SendSerializer + FrameRelay) with the log relay, the app-state sender, the
posthoc-progress sender, and the inbound client-message handler (display sizes). The FrameRelay
is the ONE consumer of the pipeline's aggregator output; the camera images ride
each frame message's image field. Flow control is newest-wins — there is no ack
window; the inbound frameAcknowledgment carries displayImageSizes only (they
drive SkellyCam's JPEG downscaling).

The frame message is fully self-contained: convention, calibrated cameras,
model definitions, instances, trackers, and the image all ride every frame. The
composition is rebuilt only when the data model or calibration changes
(pipeline start/stop, detector, camera set, calibration hot-reload).
"""
import asyncio
import json
import logging
import os
import time
from queue import Empty
from types import TracebackType

from fastapi import FastAPI
from skellycam.core.recorders.framerate_tracker import FramerateTracker, CurrentFramerate
from skellycam.core.types.type_overloads import CameraGroupIdString, FrameNumberInt
from skellycam.core.camera.config.image_rotation_types import RotationTypes
from skellycam.core.camera.config.camera_config import CameraConfigs
from skellylogs.handlers.websocket_log_queue_handler import MIN_LOG_LEVEL_FOR_WEBSOCKET
from starlette.websockets import WebSocket, WebSocketState, WebSocketDisconnect
from skellytracker.core.legacy.tracker.tracker_presets import DlcTrackerMetadata

from freemocap.api.websocket.client_messages import ClientMessageError, FrameAcknowledgment, FramesInterest, PipelineTimingInterest
from freemocap.api.websocket.frame_relay import FrameRelay
from freemocap.api.websocket.send_serializer import SendSerializer
from freemocap.app.freemocap_application import FreemocapApplication, get_freemocap_app
from freemocap.core.pipeline.realtime.camera_node_config import DEFAULT_DETECTOR_TYPE
from freemocap.core.pipeline.realtime.camera_node_config import CameraNodeConfig
from freemocap.core.skeletons.tracked_skeleton_set import build_tracked_skeletons
from freemocap.core.streaming.pipeline_timing_relay import PIPELINE_TIMING_INTERVAL_S
from freemocap.core.streaming.message_composer import compose_messages
from freemocap.pubsub.pubsub_topics import AggregationNodeOutputMessage
from freemocap.core.streaming.message_model import (
    AppStateMessage,
    CalibratedCamera,
    CameraCalibrationMatch,
    CameraRotation,
    DetailedFramerate,
    FramerateMessage,
    LogMessage,
    LogRecord,
    ProgressMessage,
    encode_message,
)
from freemocap.core.streaming.producers.producer_contexts import (
    FrameContext,
    StreamContext,
)
from freemocap.utilities.wait_functions import await_10ms

logger = logging.getLogger(__name__)


_CAMERA_ROTATION_BY_CONFIG = {
    RotationTypes.NO_ROTATION: CameraRotation.NONE,
    RotationTypes.CLOCKWISE_90: CameraRotation.CLOCKWISE_90,
    RotationTypes.ROTATE_180: CameraRotation.ROTATE_180,
    RotationTypes.COUNTERCLOCKWISE_90: CameraRotation.COUNTERCLOCKWISE_90,
}


class WebsocketServer:
    # Set by this connection's own interest message; a new connection starts without it.
    _pipeline_timing_wanted: bool = False

    def __init__(self, fastapi_app: FastAPI, websocket: WebSocket):
        self.websocket = websocket
        if not hasattr(fastapi_app, "state") or not hasattr(fastapi_app.state, "global_kill_flag"):
            raise RuntimeError(
                "FastAPI app does not have a global_kill_flag in its state"
            )
        self._log_relay = fastapi_app.state.log_relay
        self._global_kill_flag = fastapi_app.state.global_kill_flag
        self._app: FreemocapApplication = get_freemocap_app()

        self._websocket_should_continue = True
        self.ws_tasks: list[asyncio.Task] = []
        self._display_image_sizes: dict[CameraGroupIdString, dict[str, float]] | None = None

        self._frontend_framerate_trackers: dict[CameraGroupIdString, FramerateTracker] = {}
        self._server_framerate_calculators: dict[CameraGroupIdString, FramerateTracker] = {}
        self._display_framerate_trackers: dict[CameraGroupIdString, FramerateTracker] = {}
        self._last_framerate_send_time: float = 0.0
        self._camera_frame_cursors: dict[CameraGroupIdString, int] = {}
        self._pipeline_source_ids: tuple[str, ...] = ()
        self._pipeline_frame_cursor = -1
        self._last_processed_frame_at: float | None = None
        self._preview_mode = True

        # ── Standard-stream send path ────────────────────────────────────
        # One writer (the serializer owns the send lock).
        self._serializer = SendSerializer(websocket)
        # NOTE: this server does NOT load or judge calibration. The aggregation node is
        # the single owner of calibration state; the frame's cameras field is built from
        # the binding it publishes (see `_calibrated_cameras_from`). Two independent
        # trackers is what let one invalidate while the other logged forever.
        # The skeleton set, memoized on the config it is built from. Constructing one loads
        # several YAMLs off disk, and the composition check runs on every emitted frame.
        self._tracked_skeletons_cache: tuple[str, tuple] | None = None
        # The relay consumes raw frame contexts via the injected source.
        self._relay = FrameRelay(
            connection_id=websocket.query_params.get("connection_id", "unidentified"),
            serializer=self._serializer,
            source=self._await_next_frame,
            should_continue=lambda: self.should_continue,
            on_frame_sent=self._record_startup_delivery,
        )
        # The initial composition (may be image-only — rebuilt when the data
        # model changes, e.g. a pipeline starts).
        self._relay.set_composition(self._compose_current())

    def _record_startup_delivery(self, frame: FrameContext) -> None:
        startup = getattr(self._app, "startup_status", None)
        if frame.image_payload is not None and startup is not None:
            startup.record_preview_delivery()
        if frame.aggregator_output is not None:
            output = frame.aggregator_output
            if not self._has_matching_tracking_result(output):
                return
            config = output.pipeline_config
            if (config is not None and config.use_centralized_inference
                    and config.camera_node_config.skeleton_tracking_enabled
                    and not self._app.inference_service.has_result(output.pipeline_id)):
                # A timeout can still deliver camera images before tracking is ready.
                return
            if startup is not None:
                startup.record_frame_delivery(output.pipeline_id)

    @staticmethod
    def _has_matching_tracking_result(output: AggregationNodeOutputMessage) -> bool:
        """Distinguish timeout image bundles from completed inference, including no-person results."""
        config = output.pipeline_config
        if (config is not None and config.use_centralized_inference
                and config.camera_node_config.skeleton_tracking_enabled):
            return any(camera.skeleton_observation is not None for camera in output.camera_node_outputs.values())
        return True

    # ── Composition lifecycle ──────────────────────────────────────────

    def _build_stream_context(
        self,
        aggregator_output: AggregationNodeOutputMessage | None,
    ) -> StreamContext:
        camera_ids = self._current_camera_ids()
        detector_type = self._current_detector_type()
        return StreamContext(
            # Every skeleton the stream describes. Rebuilt with the context, so a detector
            # change re-derives which landmarks each skeleton measures.
            skeletons=self._tracked_skeletons(),
            camera_ids=camera_ids,
            calibrated_cameras=self._calibrated_cameras_from(aggregator_output),
            detector_type=detector_type,
            independent_trackers=self._independent_trackers(),
            pipeline_live=bool(camera_ids),
            live_image_sizes={
                cam_id: (config.width, config.height)
                for cam_id, config in self._live_camera_configs().items()
            },
        )

    def _compose_current(self):
        return compose_messages(self._build_stream_context(None))

    async def _ensure_composition(
        self,
        aggregator_output: AggregationNodeOutputMessage | None,
    ) -> None:
        """Rebuild the composition when the data model or calibration changed.

        The calibration hot-reloads on a file-mtime check; the data model is a
        simple signature (camera set, detector type, pipeline liveness, and the
        resolved calibrated cameras). The frame message is self-contained, so a
        rebuild just swaps the composition — nothing is re-emitted separately.

        This runs on EVERY emitted frame, so the signature is computed from its raw
        sources and compared BEFORE anything is built. Building the context first and
        checking afterwards costs a full skeleton construction per frame — six YAML loads
        and a 61-segment rebuild — which does not show up in the camera framerate at all,
        only in the rate frames actually reach the client.
        """
        current = self._relay.composition
        if current is not None and self._tracked_skeletons() is current.context.skeletons and self._live_context_signature(aggregator_output) == self._context_signature(
            current.context
        ):
            return
        self._relay.set_composition(compose_messages(self._build_stream_context(aggregator_output)))

    def _live_context_signature(
        self,
        aggregator_output: AggregationNodeOutputMessage | None,
    ) -> tuple:
        """The context signature, read straight from its sources.

        Must stay identical to `_context_signature`; it exists so the per-frame check does
        not have to construct a `StreamContext` (and therefore the skeletons) to run.
        """
        camera_ids = self._current_camera_ids()
        return (
            camera_ids,
            self._current_detector_type(),
            bool(camera_ids),
            self._calibrated_cameras_from(aggregator_output),
            self._independent_trackers(),
        )

    def _independent_trackers(self) -> tuple[DlcTrackerMetadata, ...]:
        """Use validated startup metadata; never touch model files on the frame path."""
        for pipeline in self._app.realtime_pipeline_manager.pipelines.values():
            if pipeline.alive:
                metadata = getattr(pipeline, "tracker_metadata", None)
                return (metadata,) if metadata is not None else ()
        return ()

    def _calibrated_cameras_from(
        self,
        aggregator_output: AggregationNodeOutputMessage | None,
    ) -> tuple[CalibratedCamera, ...]:
        """Describe every live camera, merging the aggregator's calibration binding with
        this process's fresh view of rotation + rotated image size.

        Split of responsibility: the aggregator decided WHICH calibration camera (if any)
        describes each live camera — that depends only on the calibration file and the
        camera id/index set, both of which it holds correctly. Display geometry is read
        here, because the aggregator's camera-config copy is a snapshot taken at process
        spawn and never refreshed, while `pipeline.camera_configs` is always current.

        The overlay points and the JPEG both live in the ROTATED image space, so the
        dimensions must come from the live config, not the calibration recording.

        Contains no logging. A calibration that does not fit the live cameras is reported
        once, by its owner, not once per frame by its consumer.
        """
        if aggregator_output is None:
            return ()
        configs = self._live_camera_configs()
        cameras: list[CalibratedCamera] = []
        for binding in aggregator_output.calibration_bindings:
            config = configs.get(binding.live_camera_id)
            if config is None:
                continue
            rotation = _CAMERA_ROTATION_BY_CONFIG.get(config.rotation, CameraRotation.NONE)
            # config.width / config.height are ALREADY the rotated dimensions
            # (CameraConfig.width/height swap for PORTRAIT orientation).
            image_size = (config.width, config.height)
            if binding.camera_model is None:
                cameras.append(
                    CalibratedCamera.unmatched(
                        camera_id=binding.live_camera_id,
                        camera_index=config.camera_index,
                        rotation=rotation,
                        image_size=image_size,
                    )
                )
            else:
                cameras.append(
                    CalibratedCamera.from_camera_model(
                        binding.camera_model,
                        camera_id=binding.live_camera_id,
                        camera_index=config.camera_index,
                        rotation=rotation,
                        image_size=image_size,
                        match_kind=CameraCalibrationMatch(binding.match_kind),
                        calibration_camera_id=binding.calibration_camera_id,
                    )
                )
        return tuple(cameras)

    def _live_camera_configs(self) -> CameraConfigs:
        """The live camera configs (keyed by camera id) across every alive realtime

        pipeline — the source of the rotation + rotated image size."""
        configs: CameraConfigs = {}
        for pipeline in self._app.realtime_pipeline_manager.pipelines.values():
            if pipeline.alive:
                configs.update(pipeline.camera_configs)
        return configs

    @staticmethod
    def _context_signature(ctx: StreamContext) -> tuple:
        return (ctx.camera_ids, ctx.detector_type, ctx.pipeline_live, ctx.calibrated_cameras, ctx.independent_trackers)

    def _current_camera_ids(self) -> tuple[str, ...]:
        """The sorted camera IDs across all live realtime pipelines."""
        ids: set[str] = set()
        for pipeline in self._app.realtime_pipeline_manager.pipelines.values():
            if pipeline.alive:
                ids.update(pipeline.camera_ids)
        return tuple(sorted(ids))

    def _tracked_skeletons(self) -> tuple:
        """Every skeleton the stream describes, from the live pipeline's own config.

        Read from the SAME place the aggregator reads it, so the frame's models and its
        instances cannot come from different opinions about what is being tracked.

        Memoized on the config it is derived from. Building a skeleton set means loading
        the skeleton, rest-pose, mapping, centre-of-mass and anthropometry YAMLs off disk;
        it is a pure function of that config, so it is built when the config changes and
        not once per caller.
        """
        for pipeline in self._app.realtime_pipeline_manager.pipelines.values():
            if pipeline.alive:
                return self._skeletons_for(
                    camera_node_config=pipeline.config.camera_node_config,
                    anchor_segment_name=pipeline.config.aggregator_config.anchor_segment_name,
                )
        # No pipeline yet: describe what the defaults would track, so a client connecting
        # early still receives a coherent model list.
        return self._skeletons_for(camera_node_config=CameraNodeConfig())

    def _skeletons_for(
            self,
            *,
            camera_node_config: CameraNodeConfig,
            anchor_segment_name: str | None = None,
    ) -> tuple:
        # This server DESCRIBES skeletons on the wire; it never reconstructs one, so it
        # needs bundles only. The scale window belongs to a reconstruction state, which is
        # the aggregator's business.
        cache_key = camera_node_config.model_dump_json() + str(anchor_segment_name)
        cached = self._tracked_skeletons_cache
        if cached is not None and cached[0] == cache_key:
            return cached[1]
        skeletons = build_tracked_skeletons(camera_node_config=camera_node_config, anchor_segment_name=anchor_segment_name)
        self._tracked_skeletons_cache = (cache_key, skeletons)
        return skeletons

    def _current_detector_type(self) -> str:
        """The configured detector type from the live realtime pipelines.

        One pipeline per camera set today; the frame's tracker keypoint names
        come from the first live pipeline's config. Defaults to the config
        default when no pipeline is running yet — the replace-kinds re-emit
        when the type changes.
        """
        for pipeline in self._app.realtime_pipeline_manager.pipelines.values():
            if pipeline.alive:
                return pipeline.config.camera_node_config.detector_type
        return DEFAULT_DETECTOR_TYPE

    # ── Frame source (wired to the app) ─────────────────────────────────

    async def _await_next_frame(self) -> "FrameContext | None":
        """Wait for the next frame, then compose its FrameContext.

        One frame message per frame carries images + overlays + reconstruction
        together once processing is ready (lockstep, newest-wins). While
        processing starts or stops, the same stream carries camera-only preview.
        """
        pipeline_ids = tuple(sorted(
            pipeline_id
            for pipeline_id, pipeline in self._app.realtime_pipeline_manager.pipelines.items()
            if pipeline.alive
        ))
        if pipeline_ids != self._pipeline_source_ids:
            self._pipeline_source_ids = pipeline_ids
            self._pipeline_frame_cursor = -1
            self._last_processed_frame_at = None
            self._preview_mode = True
        if not pipeline_ids:
            return await self._await_camera_only_frame()

        startup = self._app.startup_status.snapshot()
        if (startup["status"] in ("failed", "stopping", "stopped")
                and (startup["pipeline_id"] is None or startup["pipeline_id"] in pipeline_ids)):
            return await self._await_camera_only_frame()
        for pipeline_id in pipeline_ids:
            pipeline = self._app.realtime_pipeline_manager.pipelines.get(pipeline_id)
            if pipeline is None:
                continue
            config = pipeline.config
            if (config.use_centralized_inference and config.camera_node_config.skeleton_tracking_enabled
                    and not self._app.inference_service.has_result(pipeline_id)):
                return await self._await_camera_only_frame()

        outputs = [output for output in self._app.get_latest_aggregator_outputs(
            if_newer_than=self._pipeline_frame_cursor,
        ) if output.pipeline_id in pipeline_ids and self._has_matching_tracking_result(output)]
        if not outputs and self._preview_mode:
            return await self._await_camera_only_frame()
        if not outputs:
            await self._app.wait_for_realtime_result(timeout=0.5)
            outputs = [output for output in self._app.get_latest_aggregator_outputs(
                if_newer_than=self._pipeline_frame_cursor,
            ) if output.pipeline_id in pipeline_ids and self._has_matching_tracking_result(output)]
        if not outputs:
            # The readiness event can precede publication into our subscription.
            # An early wake is not a timeout or evidence that processing stalled.
            return await self._preview_after_processing_stall()
        newest = max(outputs, key=lambda m: m.frame_number)

        pipeline = self._app.realtime_pipeline_manager.pipelines.get(newest.pipeline_id)
        if pipeline is None:
            return await self._await_camera_only_frame()
        # JPEG resize+encode of every camera is milliseconds of CPU work —
        # run it off the event loop so the frame sender, log relay, and
        # framerate relays don't stall behind it each frame.
        try:
            payload = await asyncio.to_thread(
                pipeline.camera_group.get_frontend_payload_by_frame_number,
                frame_number=newest.frame_number,
                display_image_sizes=self._display_image_sizes,
            )
        except IndexError:
            # Never attach an old result to a newer camera image.
            self._pipeline_frame_cursor = newest.frame_number
            return await self._preview_after_processing_stall()
        if payload is None:
            self._pipeline_frame_cursor = newest.frame_number
            return await self._preview_after_processing_stall()
        image_bytes, mf_timestamp = payload
        await self._ensure_composition(newest)
        self._pipeline_frame_cursor = newest.frame_number
        self._preview_mode = False
        self._last_processed_frame_at = time.perf_counter()

        self._record_framerate(
            camera_group_id=newest.camera_group_id,
            frame_number=newest.frame_number,
        )
        await self._send_framerate_updates()

        return FrameContext(
            frame_number=newest.frame_number,
            timestamp=float(mf_timestamp),
            aggregator_output=newest,
            image_payload=image_bytes,
        )

    async def _preview_after_processing_stall(self) -> "FrameContext | None":
        """Keep one source through normal event/queue jitter and dropped images.

        Use elapsed wall time, not the return of an event wait: notifications
        can arrive before data. Initial preview and an actual half-second
        processing gap still expose fresh images without stale reconstruction.
        """
        if (self._preview_mode or self._last_processed_frame_at is None
                or time.perf_counter() - self._last_processed_frame_at >= 0.5):
            return await self._await_camera_only_frame()
        return None

    async def _await_camera_only_frame(self) -> "FrameContext | None":
        """Serve camera preview without borrowing any processed-frame values.

        Each frame message carries just the
        newest camera-group payload.
        """
        self._preview_mode = True
        await self._ensure_composition(None)
        payloads: dict[
            CameraGroupIdString, tuple[FrameNumberInt, float, bytes | bytearray | memoryview]
        ] = await asyncio.to_thread(
            self._app.camera_group_manager.get_latest_frontend_payloads,
            if_newer_than=self._camera_frame_cursors,
            display_image_sizes=self._display_image_sizes,
        )
        if not payloads:
            return None
        group_id, (frame_number, mf_timestamp, image_bytes) = max(
            payloads.items(), key=lambda item: item[1][0]
        )
        self._camera_frame_cursors[group_id] = int(frame_number)
        self._record_framerate(
            camera_group_id=group_id,
            frame_number=frame_number,
        )
        await self._send_framerate_updates()
        return FrameContext(
            frame_number=int(frame_number),
            timestamp=float(mf_timestamp),
            image_payload=image_bytes,
        )

    async def __aenter__(self):
        logger.debug("Entering WebsocketRunner context manager...")
        self._websocket_should_continue = True
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc_val: BaseException | None,
        exc_tb: TracebackType | None,
    ) -> None:
        logger.debug("WebsocketRunner context manager exiting...")
        self._websocket_should_continue = False
        if self.websocket.application_state == WebSocketState.CONNECTED:
            try:
                await self.websocket.close(
                    code=1008 if isinstance(exc_val, ClientMessageError) else (1011 if exc_val is not None else 1000),
                    reason="Invalid client message" if isinstance(exc_val, ClientMessageError) else ("Connection failed; see server log" if exc_val is not None else ""),
                )
            except (WebSocketDisconnect, RuntimeError, OSError):
                logger.debug("WebSocket transport already closed")
        for task in self.ws_tasks:
            if not task.done():
                task.cancel()
        logger.debug("WebsocketRunner context manager exited.")

    @property
    def should_continue(self):
        return (
            not self._global_kill_flag.value
            and self._websocket_should_continue
            and self._serializer.is_connected
        )

    async def run(self):
        logger.info("Starting websocket runner...")
        self.ws_tasks = [
            asyncio.create_task(self._relay.run(), name="WebsocketMessageRelay"),
            asyncio.create_task(self._logs_relay(), name="WebsocketLogsRelay"),
            asyncio.create_task(self._client_message_handler(), name="WebsocketClientMessageHandler"),
            asyncio.create_task(self._app_state_sender(), name="WebsocketAppStateSender"),
            asyncio.create_task(self._posthoc_progress_sender(), name="WebsocketPosthocProgressSender"),
            asyncio.create_task(self._pipeline_timing_sender(), name="WebsocketPipelineTimingSender"),
        ]

        try:
            done, _ = await asyncio.wait(self.ws_tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        except WebSocketDisconnect:
            logger.info("Client disconnected")
        except Exception as e:
            logger.exception(f"Error in websocket runner: {e.__class__}: {e}")
            self._websocket_should_continue = False
            raise
        finally:
            self._websocket_should_continue = False
            self._set_pipeline_timing_wanted(False)
            for task in self.ws_tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*self.ws_tasks, return_exceptions=True)

    async def _app_state_sender(self):
        logger.info("Starting app-state sender task...")
        previous_state: dict | None = None
        try:
            while self.should_continue:
                state_dict = self._app.to_state_dict()
                if previous_state is None or state_dict != previous_state:
                    message = AppStateMessage.from_state_dict(
                        server_pid=os.getpid(), state=state_dict
                    )
                    await self._serializer.send_message(encode_message(message))
                await asyncio.sleep(1.0)
                previous_state = state_dict
        except asyncio.CancelledError:
            pass
        except WebSocketDisconnect:
            logger.info("Client disconnected, ending app-state sender task...")
        except Exception as e:
            logger.exception(f"Error in app-state sender: {e.__class__}: {e}")
            self._websocket_should_continue = False
            raise

    async def _posthoc_progress_sender(self) -> None:
        """Deliver complete retained task snapshots without consuming worker queues."""
        logger.info("Starting posthoc-progress sender task...")
        try:
            while self.should_continue:
                from freemocap.api.task_interface import task_snapshot
                snapshot = task_snapshot(self._app)
                await self._serializer.send_message(encode_message(ProgressMessage(snapshot=snapshot)))
                await asyncio.sleep(0.5)
        except asyncio.CancelledError:
            pass
        except WebSocketDisconnect:
            logger.info("Client disconnected, ending posthoc-progress sender task...")
        except Exception as e:
            logger.exception(f"Error in posthoc-progress sender: {e.__class__}: {e}")
            self._websocket_should_continue = False
            raise

    def _set_pipeline_timing_wanted(self, wanted: bool) -> None:
        if wanted == self._pipeline_timing_wanted:
            return
        self._pipeline_timing_wanted = wanted
        if wanted:
            self._app.pipeline_timing_relay.add_interest(self)
        else:
            self._app.pipeline_timing_relay.remove_interest(self)

    async def _pipeline_timing_sender(self) -> None:
        """Send a copy of each new pipeline-timing build while this connection wants them."""
        sent_build: int | None = None
        try:
            while self.should_continue:
                if self._pipeline_timing_wanted:
                    build, messages = self._app.pipeline_timing_relay.latest(
                        self._app.realtime_pipeline_manager.pipelines, self._app.posthoc_pipeline_manager.pipelines)
                    if build != sent_build:
                        sent_build = build
                        for message in messages:
                            await self._serializer.send_message(message)
                await asyncio.sleep(PIPELINE_TIMING_INTERVAL_S)
        except asyncio.CancelledError:
            pass
        except WebSocketDisconnect:
            logger.info("Client disconnected, ending pipeline-timing sender task...")
        except Exception as e:
            logger.exception(f"Error in pipeline-timing sender: {e.__class__}: {e}")
            self._websocket_should_continue = False
            raise

    def _record_framerate(
        self,
        *,
        camera_group_id: CameraGroupIdString,
        frame_number: FrameNumberInt,
    ) -> None:
        """Count each delivered camera-group frame once, regardless of capture-ID gaps.

        Newest-wins delivery deliberately skips capture frames. Dividing elapsed
        delivery time by those gaps reports an inferred capture rate, not the
        server's delivered rate. Neither camera count nor frame-ID jumps belong
        in this calculation.
        """
        if camera_group_id not in self._server_framerate_calculators:
            self._server_framerate_calculators[camera_group_id] = FramerateTracker.create(
                framerate_source="Server delivery")
        self._server_framerate_calculators[camera_group_id].update(time.perf_counter_ns())
        if camera_group_id not in self._display_framerate_trackers:
            self._display_framerate_trackers[camera_group_id] = FramerateTracker.create(
                framerate_source="Display")
        self._display_framerate_trackers[camera_group_id].update(time.perf_counter_ns())

    async def _send_framerate_updates(self) -> None:
        now = time.perf_counter()
        if now - self._last_framerate_send_time < 0.25:
            return
        for camera_group_id, server_calc in self._server_framerate_calculators.items():
            if camera_group_id not in self._display_framerate_trackers:
                continue
            if not server_calc.has_data:
                continue
            server_framerate = server_calc.current_framerate
            display_tracker = self._display_framerate_trackers[camera_group_id]
            if server_framerate and display_tracker.has_data:
                message = FramerateMessage(
                    camera_group_id=camera_group_id,
                    backend_framerate=DetailedFramerate.from_current_framerate(server_framerate),
                    frontend_framerate=DetailedFramerate.from_current_framerate(display_tracker.current_framerate),
                )
                await self._serializer.send_message(encode_message(message))
                # Keep the preceding timestamp so the interval crossing a
                # statistics publication (including a stall) is still counted.
                server_calc.frame_durations_ns.clear()
                display_tracker.frame_durations_ns.clear()
        self._last_framerate_send_time = now

    async def _logs_relay(self, ws_log_level: int = int(MIN_LOG_LEVEL_FOR_WEBSOCKET)):
        logger.info("Starting websocket log relay listener...")
        with self._log_relay.subscribe() as logs_queue:
            try:
                while self.should_continue:
                    # A socket send (or a filtered record) need not yield. Give
                    # disconnect callbacks and cancellation time even under load.
                    await asyncio.sleep(0)
                    if not self.should_continue:
                        break
                    if self.websocket.client_state == WebSocketState.CONNECTED:
                        try:
                            log_entry: dict = logs_queue.get_nowait()
                        except Empty:
                            await await_10ms()
                            continue
                        except (EOFError, OSError) as error:
                            logger.error(
                                "Log queue read failed (%s: %s)",
                                error.__class__.__name__,
                                error,
                            )
                            self._websocket_should_continue = False
                            raise
                        if not isinstance(log_entry, dict):
                            continue
                        if log_entry.get("levelno", 0) < ws_log_level:
                            continue
                        message = LogMessage(record=LogRecord.from_logging_dict(log_entry))
                        await self._serializer.send_message(encode_message(message))
                    else:
                        await await_10ms()
            except asyncio.CancelledError:
                logger.debug("Log relay task cancelled")
            except WebSocketDisconnect:
                logger.info("Client disconnected, ending log relay task...")
            except Exception as e:
                logger.exception(
                    f"Error in websocket log relay: {e.__class__.__name__}: {e or '(no message)'} "
                    f"— ws state: {self.websocket.client_state}"
                )
                self._websocket_should_continue = False
                raise

    async def _client_message_handler(self):
        """Handle messages from the client, including settings messages."""
        logger.info("Starting client message handler...")
        try:
            while self.should_continue:
                message = await self.websocket.receive()
                if message:
                    msg_type = message.get("type", "")

                    if msg_type == "websocket.disconnect":
                        logger.info(f"Received websocket disconnect (code={message.get('code', 'unknown')})")
                        self._websocket_should_continue = False
                        break

                    if "text" in message:
                        text_content = message.get("text", "")
                        if text_content.strip().startswith("{") or text_content.strip().startswith("["):
                            try:
                                data = json.loads(text_content)

                                if not isinstance(data, dict):
                                    raise ClientMessageError('Expected a JSON object')
                                if "frameNumber" in data:
                                    self._display_image_sizes = FrameAcknowledgment.model_validate(data).display_sizes()
                                elif "pipelineTiming" in data:
                                    self._set_pipeline_timing_wanted(
                                        PipelineTimingInterest.model_validate(data).pipelineTiming)
                                elif "frames" in data:
                                    self._relay.frames_wanted = FramesInterest.model_validate(data).frames
                                else:
                                    logger.debug("Received unhandled JSON message: %s", list(data))
                            except (ValueError, TypeError) as error:
                                raise ClientMessageError('Invalid client message') from error
                        else:
                            if text_content.startswith("ping"):
                                await self._serializer.send_raw_text("pong")
                            elif text_content.startswith("pong"):
                                pass
                            else:
                                logger.info(f"Websocket received message: `{text_content}`")
                    elif "bytes" in message:
                        logger.debug("Received binary websocket message (%d bytes)", len(message["bytes"]))
                    else:
                        raise RuntimeError(f"Received unexpected message format: {message}")

        except asyncio.CancelledError:
            logger.debug("Client message handler task cancelled")
        except Exception as e:
            logger.exception(f"Error handling client message: {e.__class__}: {e}")
            self._websocket_should_continue = False
            raise
        finally:
            logger.info("Ending client message handler...")
