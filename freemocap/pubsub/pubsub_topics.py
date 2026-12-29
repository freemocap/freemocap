"""
PubSub topic definitions for the pipeline system.

Each Message + Topic pair defines a typed channel. Topics auto-register
via __init_subclass__ so the PubSubTopicManager discovers them at startup.
"""
from freemocap.core.tasks.triangulation.helpers.reprojection_diagnostics import NamedReprojectionDiagnostics
import logging
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

import numpy as np
from skellyforge.core.data_tensors.channel_values import ChannelValues
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellycam.core.types.type_overloads import (
    CameraGroupIdString,
    CameraIdString,
    CameraIndexInt,
    MultiframeTimestampFloat,
)
from skellytracker.core.data_primitives.observation import Observation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.pipeline.realtime.hand_observations import HandObservation
from freemocap.core.pipeline.realtime.realtime_pipeline_config import RealtimePipelineConfig
from freemocap.core.tasks.calibration.live_capture.capture_status import CalibrationCaptureStatus
from freemocap.core.tasks.calibration.live_check.check_status import CalibrationCheck
from freemocap.core.tasks.calibration.shared.board_on_ground import BoardOnGround
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tasks.calibration.shared.calibration_update import CalibrationUpdateRequest
from freemocap.core.tasks.calibration.shared.loaded_calibration import LoadedCalibration
from freemocap.core.skeletons.skeleton_reconstruction import SkeletonReconstruction
from freemocap.core.types.type_overloads import (
    FrameNumberInt,
    PipelineIdString,
    TrackedPointNameString,
)
from freemocap.pubsub.pubsub_abcs import TopicMessageABC, create_topic

logger = logging.getLogger(__name__)


@dataclass
class ProcessFrameNumberMessage(TopicMessageABC):
    frame_number: int = 0

    def __post_init__(self) -> None:
        if self.frame_number < 0:
            raise ValueError(f"frame_number must be >= 0, got {self.frame_number}")


@dataclass
class CalibrationUpdateCommand:
    request_id: str
    request: CalibrationUpdateRequest


@dataclass
class PipelineConfigUpdateMessage(TopicMessageABC):
    pipeline_config: RealtimePipelineConfig = None
    calibration_update: CalibrationUpdateCommand | None = None


@dataclass
class CalibrationUpdateResultMessage(TopicMessageABC):
    request_id: str
    calibration: LoadedCalibration | None = None
    error: str | None = None


@dataclass
class CameraNodeOutputMessage(TopicMessageABC):
    camera_id: CameraIdString = ""
    frame_number: FrameNumberInt = 0
    capture_timestamp_s: float | None = None
    # Original SkellyCam integer midpoint; do not recover this from float seconds.
    capture_timestamp_ns: int | None = None
    # Rotation code and rotated (width, height) of the image processed for this frame.
    image_rotation: int | None = None
    image_size: tuple[int, int] | None = None
    charuco_observation: Observation | None = None
    skeleton_observation: Observation | None = None
    raw_skeleton_observation: Observation | None = None

    def __post_init__(self) -> None:
        if self.frame_number < 0:
            raise ValueError(f"frame_number must be >= 0, got {self.frame_number}")


# Published by RealtimeSkeletonInferenceNode when GPU mode is on. One message
# per processed multi-camera frame, holding per-camera skeleton observations
# from a single batched ONNX call. Aggregator merges this with per-camera
# CameraNodeOutputMessage (which carries charuco only in this mode) by
# (frame_number).

@dataclass
class SkeletonInferenceResultMessage(TopicMessageABC):
    frame_number: FrameNumberInt = 0
    per_camera_skeleton: dict[CameraIdString, Observation | None] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.frame_number < 0:
            raise ValueError(f"frame_number must be >= 0, got {self.frame_number}")


@dataclass
class VideoNodeOutputMessage(TopicMessageABC):
    camera_id: CameraIdString = ""
    frame_number: FrameNumberInt = 0
    observation: Observation = None

    def __post_init__(self) -> None:
        if self.frame_number < 0:
            raise ValueError(f"frame_number must be >= 0, got {self.frame_number}")


@dataclass(frozen=True, slots=True)
class LiveCameraCalibrationBinding:
    """Which calibration camera (if any) describes one live camera, and how it was found.

    Published for EVERY live camera, including the ones no calibration camera matched, so
    the websocket layer can describe the whole live camera set rather than silently
    dropping the cameras a stale calibration does not cover.
    """

    live_camera_id: CameraIdString
    camera_index: CameraIndexInt
    match_kind: str
    """`CalibrationMatchKind` value."""
    calibration_camera_id: str | None
    camera_model: CameraModel | None
    """None when nothing was bound — the live camera has no usable calibration."""


@dataclass
class AggregationNodeOutputMessage(TopicMessageABC):
    frame_number: FrameNumberInt = 0
    keypoint_status: ChannelValues | None = None
    hand_observations: tuple[HandObservation, ...] = ()
    raw_keypoints_arrays: ChannelValues | None = None
    capture_timestamp_s: float | None = None
    pipeline_id: PipelineIdString = ""
    pipeline_config: RealtimePipelineConfig = None
    camera_group_id: CameraGroupIdString = ""
    camera_node_outputs: dict[CameraIdString, CameraNodeOutputMessage] = field(default_factory=dict)
    # Every tracked keypoint this frame, from every detector, in one flat dict. Detector
    # name spaces do not collide (a pose detector emits `left_knee`, a charuco detector
    # emits `CharucoCorner-0`), and each skeleton's mapping takes only what it recognizes.
    keypoints_arrays: Mapping[TrackedPointNameString, np.ndarray] = field(default_factory=dict)
    # Singleton models use their model ID. Independent hands use their track ID
    # so two instances of the same sided model can coexist. A session tracking a
    # person and a charuco board publishes two; nothing downstream may assume one. Empty
    # for a frame where nothing hydrated at all.
    reconstructions: dict[str, SkeletonReconstruction] = field(default_factory=dict)
    # The aggregator is the ONLY owner of calibration state; everything downstream
    # forwards this rather than loading and judging the calibration a second time.
    reprojection_diagnostics: tuple[NamedReprojectionDiagnostics, ...] = ()
    calibration_bindings: tuple[LiveCameraCalibrationBinding, ...] = ()
    calibration_applicable: bool = False
    """Whether the loaded calibration describes this camera set. False is a normal,
    expected mode (2D-only) — not an error."""
    calibration_capture: CalibrationCaptureStatus | None = None
    """Set while a calibration is being recorded."""
    calibration_check: CalibrationCheck | None = None
    """How well the loaded calibration fits what the cameras see, once enough of it was seen."""

    def __post_init__(self) -> None:
        if self.frame_number < 0:
            raise ValueError(f"frame_number must be >= 0, got {self.frame_number}")
        for cam_output in self.camera_node_outputs.values():
            if cam_output.frame_number != self.frame_number:
                raise ValueError(
                    f"CameraNodeOutputMessage for camera {cam_output.camera_id} "
                    f"has frame number {cam_output.frame_number} which does not match "
                    f"AggregationNodeOutputMessage frame number {self.frame_number}"
                )

    def camera_ids(self) -> list[CameraIdString]:
        return list(self.camera_node_outputs.keys())


# Each instrumented node batches its per-stage elapsed-ms samples and publishes
# them periodically. The aggregator runs a reporter thread that subscribes,
# maintains rolling buffers across all nodes, and prints one consolidated
# report. Camera-node samples for the same stage collapse across camera_id
# into ensemble statistics so adding cameras doesn't multiply log volume.

@dataclass
class PipelineTimingMessage(TopicMessageABC):
    node_kind: str = ""              # "camera" | "skeleton_inference" | "aggregator"
    node_label: str = ""             # human-readable label for log section headers
    camera_id: CameraIdString | None = None  # set only for camera nodes
    samples: dict[str, list[float]] = field(default_factory=dict)  # stage -> elapsed_ms batch


@dataclass
class CalibrationRecordingStateMessage(TopicMessageABC):
    """To the aggregator, when a calibration recording starts and when it ends."""

    recording_info: RecordingInfo | None = None
    is_active: bool = False
    keep_detections: bool = True
    align_to_ground_plane: bool = False
    board_on_ground: BoardOnGround | None = None
    """Where the user has set the ground plane, before this recording."""
    image_sizes: dict[CameraIdString, tuple[int, int]] = field(default_factory=dict)
    """Width and height of the rotated images. The aggregator's own copy of the camera settings can be out of date."""


@dataclass
class CalibrationDetectionsSavedMessage(TopicMessageABC):
    """From the aggregator, once the board detections of an ended recording are on disk."""

    recording_uuid: str = ""
    board: CharucoBoardDefinition | None = None
    """The board the cameras saw. None when they saw none."""


@dataclass
class SetGroundPlaneMessage(TopicMessageABC):
    """To the aggregator: the board lies on the ground now, where the cameras see it."""

    request_id: str = ""


@dataclass
class GroundPlaneSetMessage(TopicMessageABC):
    """The answer to it."""

    request_id: str = ""
    board_on_ground: BoardOnGround | None = None
    calibration: LoadedCalibration | None = None
    """The calibration in use, which stands on it now and was saved that way."""
    kept_calibration: str | None = None
    """Why the calibration in use was left as it is. The next one stands on the board all the same."""
    error: str | None = None


@dataclass
class BoardRecognizedMessage(TopicMessageABC):
    """From a camera node that was told to find out which board it is."""

    board: CharucoBoardDefinition | None = None


@dataclass
class SkeletonFitterResetMessage(TopicMessageABC):
    """Clear the rolling bone-length windows on every live pipeline.

    Presence of this message in the subscription queue signals the aggregator to
    reset its temporal state (the keypoint filter + velocity gate).
    """


ProcessFrameNumberTopic = create_topic(ProcessFrameNumberMessage)
PipelineConfigUpdateTopic = create_topic(PipelineConfigUpdateMessage)
CalibrationUpdateResultTopic = create_topic(CalibrationUpdateResultMessage)
CameraNodeOutputTopic = create_topic(CameraNodeOutputMessage)
SkeletonInferenceResultTopic = create_topic(SkeletonInferenceResultMessage)
VideoNodeOutputTopic = create_topic(VideoNodeOutputMessage, queue_maxsize=0)  # unbounded: posthoc video nodes finish before aggregation node starts , #TODO - shouldnt thouh, agg node should run concurrently w/ video nodes
AggregationNodeOutputTopic = create_topic(AggregationNodeOutputMessage)
PipelineTimingTopic = create_topic(PipelineTimingMessage)
CalibrationRecordingStateTopic = create_topic(CalibrationRecordingStateMessage)
CalibrationDetectionsSavedTopic = create_topic(CalibrationDetectionsSavedMessage)
SetGroundPlaneTopic = create_topic(SetGroundPlaneMessage)
GroundPlaneSetTopic = create_topic(GroundPlaneSetMessage)
BoardRecognizedTopic = create_topic(BoardRecognizedMessage)
SkeletonFitterResetTopic = create_topic(SkeletonFitterResetMessage)


