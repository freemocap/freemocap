from freemocap.api.http.onnx.onnx_router import onnx_router
from freemocap.api.http.onnx.pipeline_setup_router import pipeline_setup_router
from freemocap.api.http.onnx.system_information_router import system_information_router
from freemocap.api.http.streaming.streaming_router import streaming_router
from freemocap.api.http.capture.capture_router import capture_router
from freemocap.api.http.recording_import.import_router import import_router
from freemocap.api.http.recordings.processing_router import processing_router
from freemocap.api.http.recordings.resources_router import recordings_router
from freemocap.api.http.recordings.exports_router import recording_exports_router
from freemocap.api.http.dlc.dlc_router import dlc_router
from skellycam.api.http.cameras.camera_router import camera_router
from freemocap.api.http.playback.playback_router import playback_router
from freemocap.api.http.posthoc.tasks_router import tasks_router
from freemocap.api.http.posthoc.exports_router import exports_router

from freemocap.api.http.app.health import health_router
from freemocap.api.http.app.shutdown import shutdown_router
from freemocap.api.http.blender.blender_router import blender_router
from freemocap.api.http.calibration.calibration_router import calibration_router
from freemocap.api.http.ffmpeg.ffmpeg_router import ffmpeg_router
from freemocap.api.http.mocap.mocap_router import mocap_router
from freemocap.api.http.realtime.realtime_router import realtime_router
from freemocap.api.http.telemetry.telemetry_router import telemetry_router
from freemocap.api.http.tracker.tracker_router import tracker_router

APP_ROUTERS = [health_router,
               shutdown_router]

SKELLYCAM_ROUTERS = [
    camera_router,
]

FREEMOCAP_ROUTERS = [streaming_router, capture_router, import_router, processing_router, recordings_router, recording_exports_router, exports_router, tasks_router, realtime_router,
                     calibration_router,
                     mocap_router,
                     blender_router,
                     ffmpeg_router,
                     onnx_router, pipeline_setup_router, system_information_router, dlc_router,
                     playback_router,
                     telemetry_router,
                     tracker_router
                     ]
