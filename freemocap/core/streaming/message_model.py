"""The self-describing message model (frozen slots dataclasses + CBOR codec).

Every wire message is a frozen-slots dataclass that COMPOSES a MessageEnvelope
(version / timestamp / sequence) and declares a ClassVar "kind" discriminator.
There is no base class: the Message Protocol is the structural contract, and
encode_message is the single serialization gate (composition over inheritance).

The frame message is a fully self-contained document: convention, calibrated
cameras, model definitions, per-frame model instances, tracker observations,
and the image - a single frame decodes with zero prior state. Rendering bones
joins channel rows by index against the model's ordered symbol tables.

to_cbor_message() returns plain CBOR-encodable types (dict/list/scalar) - no
cbor2 import. Only encode_message touches cbor2.
"""
from __future__ import annotations

import struct
import time
from dataclasses import dataclass, field, fields, is_dataclass
from enum import Enum, StrEnum
from typing import Any, ClassVar, Protocol, runtime_checkable

import cbor2
from pydantic import BaseModel
from freemocap.core.skeletons.rigid_object_geometry import RigidObjectGeometry
from freemocap.core.pipeline.posthoc.task_snapshot import TaskRegistrySnapshot
from freemocap.core.diagnostics.pipeline_diagnostics import PipelineDiagnostics
from freemocap.core.types.channel_kind import ChannelKind
from skellyforge.core.data_tensors.layout_definitions import AxisDefinition, SourceIdentity, TensorLayout
from skellycam.core.types.type_overloads import (
    CameraGroupIdString,
    CameraIdString,
    CameraIndexInt,
)
from freemocap.core.streaming.rest_geometry import (
    PrimaryAxis,
    ModelConnectionGroup,
    ModelLandmarkGroup,
    RestLandmark,
    RestSegment,
    ModelAttachedLines,
    ModelPresentation,
)
from freemocap.core.tasks.calibration.live_capture.capture_status import CalibrationCaptureStatus  # noqa: TC001 - evaluated by beartype
from freemocap.core.tasks.calibration.live_check.check_status import CalibrationCheck  # noqa: TC001 - evaluated by beartype
from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics  # noqa: TC001 - evaluated by beartype
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics  # noqa: TC001 - evaluated by beartype
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel  # noqa: TC001 - evaluated by beartype
from skellycam.core.recorders.framerate_tracker import CurrentFramerate  # noqa: TC002 - evaluated by beartype
from skellyforge.core.skeleton.components.color_palette import ColorPalette  # noqa: TC002 - evaluated by beartype
from skellyforge.core.skeleton.pose.rest_pose import RestPose  # noqa: TC002 - evaluated by beartype
from skellyforge.core.skeleton.skeleton_definition import SkeletonDefinition  # noqa: TC002 - evaluated by beartype

CURRENT_VERSION: int = 0

# The one model_id the streaming layer emits for the standard human.
STANDARD_HUMAN_MODEL_ID: str = "standard_human"


class MessageKind(StrEnum):
    FRAME = "frame"
    LOG = "log"
    FRAMERATE = "framerate"
    APP_STATE = "app_state"
    PROGRESS = "progress"


class Units(StrEnum):
    MILLIMETERS = "mm"
    CENTIMETERS = "cm"
    METERS = "m"


class Handedness(StrEnum):
    RIGHT = "right"
    LEFT = "left"


class Axis(StrEnum):
    PLUS_X = "+x"
    MINUS_X = "-x"
    PLUS_Y = "+y"
    MINUS_Y = "-y"
    PLUS_Z = "+z"
    MINUS_Z = "-z"


class RotationFrame(StrEnum):
    LOCAL = "local"
    WORLD = "world"


class RotationForm(StrEnum):
    QUATERNION = "quaternion"
    EULER = "euler"


class CameraRotation(StrEnum):
    NONE = "none"
    CLOCKWISE_90 = "clockwise_90"
    ROTATE_180 = "rotate_180"
    COUNTERCLOCKWISE_90 = "counterclockwise_90"


class CameraCalibrationMatch(StrEnum):
    """How a live camera was matched to the loaded calibration.

    UNMATCHED is a normal, expected state — cameras get replugged and the calibration
    on hand often does not describe them. Such a camera still streams images and 2D
    overlays; it just carries no intrinsics/extrinsics and cannot be triangulated.
    """

    EXACT = "exact"
    GEOMETRY = "geometry"
    INDEX = "index"
    ESTIMATED = "estimated"
    UNMATCHED = "unmatched"


# - Envelope (composed, not inherited) -

@dataclass(frozen=True, slots=True)
class MessageEnvelope:
    """The shared identity/ordering metadata every message composes."""

    version: int = CURRENT_VERSION
    timestamp: float = 0.0
    sequence: int = 0

    def to_cbor_message(self) -> dict[str, Any]:
        return {"version": self.version, "timestamp": self.timestamp, "sequence": self.sequence}


@runtime_checkable
class Message(Protocol):
    """The structural contract every wire message satisfies (no inheritance)."""

    kind: ClassVar[MessageKind]
    envelope: MessageEnvelope


# - Frame payload dataclasses -

@dataclass(frozen=True, slots=True)
class CoordinateConvention:
    units: Units = Units.MILLIMETERS
    handedness: Handedness = Handedness.RIGHT
    up_axis: Axis = Axis.PLUS_Z
    forward_axis: Axis = Axis.PLUS_Y
    rotation_frame: RotationFrame = RotationFrame.LOCAL
    rotation_form: RotationForm = RotationForm.QUATERNION

    def to_cbor_message(self) -> dict[str, str]:
        return {
            "units": self.units.value,
            "handedness": self.handedness.value,
            "up_axis": self.up_axis.value,
            "forward_axis": self.forward_axis.value,
            "rotation_frame": self.rotation_frame.value,
            "rotation_form": self.rotation_form.value,
        }


@dataclass(frozen=True, slots=True)
class CameraIntrinsicsMessage:
    fx: float
    fy: float
    cx: float
    cy: float
    k1: float = 0.0
    k2: float = 0.0
    p1: float = 0.0
    p2: float = 0.0

    @classmethod
    def from_camera_intrinsics(cls, intrinsics: CameraIntrinsics) -> "CameraIntrinsicsMessage":
        return cls(
            fx=float(intrinsics.fx),
            fy=float(intrinsics.fy),
            cx=float(intrinsics.cx),
            cy=float(intrinsics.cy),
            k1=float(intrinsics.k1),
            k2=float(intrinsics.k2),
            p1=float(intrinsics.p1),
            p2=float(intrinsics.p2),
        )

    def to_cbor_message(self) -> dict[str, float]:
        return {f.name: getattr(self, f.name) for f in fields(self)}


@dataclass(frozen=True, slots=True)
class CameraExtrinsicsMessage:
    quaternion_wxyz: tuple[float, float, float, float]
    translation: tuple[float, float, float]

    @classmethod
    def from_camera_extrinsics(cls, extrinsics: CameraExtrinsics) -> "CameraExtrinsicsMessage":
        return cls(
            quaternion_wxyz=tuple(float(c) for c in extrinsics.quaternion_wxyz),
            translation=tuple(float(c) for c in extrinsics.translation),
        )

    def to_cbor_message(self) -> dict[str, Any]:
        return {"quaternion_wxyz": list(self.quaternion_wxyz), "translation": list(self.translation)}


@dataclass(frozen=True, slots=True)
class CalibratedCamera:
    """One calibrated camera on the wire.

    ``rotation`` + ``image_size`` define the ROTATED image coordinate space: the
    2D overlay points and the JPEG both live in this space (the backend rotates
    the image once, per the live camera config, before tracking and encoding), so
    a consumer scales overlays by ``image_size`` and needs no separate rotation.
    ``intrinsics``/``extrinsics`` are the calibration for that same rotated space, and
    are None when ``match_kind`` is UNMATCHED — the array describes EVERY live camera,
    including the ones the loaded calibration does not cover, so a consumer can tell
    "no calibration for this camera" apart from "this camera is not streaming".

    ``index`` is the LIVE camera's index, not the calibration's: an unmatched camera has
    no calibration entry to take one from.
    """

    id: CameraIdString
    index: CameraIndexInt
    rotation: CameraRotation
    image_size: tuple[int, int]
    intrinsics: CameraIntrinsicsMessage | None = None
    extrinsics: CameraExtrinsicsMessage | None = None
    world_position: tuple[float, float, float] = (0.0, 0.0, 0.0)
    world_orientation: tuple[tuple[float, float, float], ...] = ()
    match_kind: CameraCalibrationMatch = CameraCalibrationMatch.EXACT
    calibration_camera_id: str | None = None
    """The calibration camera this one was bound to. Differs from ``id`` only when
    matched by index — which means the intrinsics may belong to a different physical
    camera. None when unmatched."""

    @classmethod
    def from_camera_model(
        cls,
        camera_model: CameraModel,
        *,
        camera_id: CameraIdString,
        camera_index: CameraIndexInt,
        rotation: CameraRotation,
        image_size: tuple[int, int],
        match_kind: CameraCalibrationMatch = CameraCalibrationMatch.EXACT,
        calibration_camera_id: str | None = None,
    ) -> "CalibratedCamera":
        return cls(
            id=CameraIdString(camera_id),
            index=CameraIndexInt(camera_index),
            rotation=rotation,
            image_size=(int(image_size[0]), int(image_size[1])),
            intrinsics=CameraIntrinsicsMessage.from_camera_intrinsics(camera_model.intrinsics),
            extrinsics=CameraExtrinsicsMessage.from_camera_extrinsics(camera_model.extrinsics),
            world_position=tuple(float(c) for c in camera_model.world_position),
            world_orientation=tuple(tuple(float(v) for v in row) for row in camera_model.world_orientation),
            match_kind=match_kind,
            calibration_camera_id=calibration_camera_id or camera_model.id,
        )

    @classmethod
    def unmatched(
        cls,
        *,
        camera_id: CameraIdString,
        camera_index: CameraIndexInt,
        rotation: CameraRotation,
        image_size: tuple[int, int],
    ) -> "CalibratedCamera":
        """A live camera the loaded calibration does not describe.

        It streams and its 2D overlays scale correctly; it simply has no 3D.
        """
        return cls(
            id=CameraIdString(camera_id),
            index=CameraIndexInt(camera_index),
            rotation=rotation,
            image_size=(int(image_size[0]), int(image_size[1])),
            intrinsics=None,
            extrinsics=None,
            match_kind=CameraCalibrationMatch.UNMATCHED,
            calibration_camera_id=None,
        )

    def to_cbor_message(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "index": self.index,
            "rotation": self.rotation.value,
            "image_size": list(self.image_size),
            "intrinsics": self.intrinsics.to_cbor_message() if self.intrinsics is not None else None,
            "extrinsics": self.extrinsics.to_cbor_message() if self.extrinsics is not None else None,
            "world_position": list(self.world_position),
            "world_orientation": [list(row) for row in self.world_orientation],
            "match_kind": self.match_kind.value,
            "calibration_camera_id": self.calibration_camera_id,
        }


@dataclass(frozen=True, slots=True)
class ModelDefinition:
    """One skeleton's static definition, shared by its instances.

    Generic: a tracked human and a tracked charuco board are two of these. The definition
    is DIMENSIONLESS - lengths and rest positions are fractions of `scale_reference_name` -
    so a size lives on the per-frame instance, not here.
    """

    model_id: str
    segments: tuple[RestSegment, ...]
    landmarks: tuple[RestLandmark, ...]
    # Segment-origin connection edges: (parent_segment, child_segment) name pairs,
    # derived from the rest pose's parent tree. The frontend draws these edges
    # directly - the model is the single source of truth, never re-derived client-side.
    connections: tuple[tuple[str, str], ...]
    # Landmark-level structure, colours already resolved. A one-segment model has no
    # segment connections at all, so this is the only structure it can offer - and it is
    # what stops a client rebuilding a board's grid from config or a marker quad from a
    # name.
    landmark_groups: tuple[ModelLandmarkGroup, ...] = ()
    landmark_connections: tuple[ModelConnectionGroup, ...] = ()
    # What this model's `1.0` MEANS: "body_height" for the human, "square_length" for a
    # charuco board. Lets a client render "height 1684 mm" or "square 54.2 mm" without
    # either side hardcoding which model it is looking at.
    scale_reference_name: str = "body_height"
    presentation: ModelPresentation | None = None
    tracker_connections: tuple[tuple[str, str], ...] = ()
    object_geometry: RigidObjectGeometry | None = None

    @classmethod
    def from_skeleton(
        cls,
        *,
        model_id: str,
        skeleton: SkeletonDefinition,
        rest_pose: RestPose,
        palette: ColorPalette,
        scale_reference_name: str,
        tracker_connections: tuple[tuple[str, str], ...] = (),
        object_geometry: RigidObjectGeometry | None = None,
    ) -> "ModelDefinition":
        """Project any skeleton onto the wire.

        Nothing here is human-specific - it reads whatever the skeleton declares. A
        one-segment board yields one segment, no connections, and whatever landmark groups
        it was built with.
        """
        return cls(
            model_id=model_id,
            scale_reference_name=scale_reference_name,
            tracker_connections=tracker_connections,
            object_geometry=object_geometry,
            presentation=ModelPresentation(
                attached_lines=tuple(ModelAttachedLines.from_attached_lines(item) for item in skeleton.presentation_lines),
                excluded_origin_edges=skeleton.presentation.excluded_origin_edges,
                excluded_bones=skeleton.presentation.excluded_bones,
                connection_materials=tuple({'group': item.group, 'material': {
                    'color': item.material.color, 'opacity': item.material.opacity}}
                    for item in skeleton.presentation.connection_materials),
            ) if skeleton.presentation is not None else None,
            landmark_groups=tuple(
                ModelLandmarkGroup(
                    name=group.name,
                    landmark_names=tuple(group.landmark_names),
                    color=palette.color_for(tags=group.tags),
                )
                for group in skeleton.landmark_groups.values()
            ),
            landmark_connections=tuple(
                ModelConnectionGroup(
                    name=group.name,
                    pairs=tuple((pair[0], pair[1]) for pair in group.pairs),
                    color=palette.color_for(tags=group.tags),
                )
                for group in skeleton.landmark_connections.values()
            ),
            segments=tuple(
                RestSegment(
                    name=segment.name,
                    parent=rest_pose.parents[segment.name],
                    primary_axis=PrimaryAxis.from_spatial_axis(
                        segment.frame_definition.primary_axis
                    ),
                    rest_orientation=tuple(
                        float(c)
                        for c in rest_pose.segment_orientations[segment.name].as_array()
                    ),
                    length_proportion=float(segment.length),
                    is_fully_specified=segment.is_fully_specified,
                )
                for segment in skeleton.segments.values()
            ),
            landmarks=tuple(
                RestLandmark(
                    name=name,
                    rest_position=tuple(
                        float(c) for c in rest_pose.landmark_positions[name].array
                    ),
                )
                for name in skeleton.landmarks
            ),
            connections=tuple(
                (str(rest_pose.parents[segment.name]), str(segment.name))
                for segment in skeleton.segments.values()
                if rest_pose.parents[segment.name] is not None
            ),
        )

    def to_cbor_message(self) -> dict[str, Any]:
        return {
            "model_id": self.model_id,
            **({'presentation': self.presentation.to_cbor_message()} if self.presentation is not None else {}),
            **({'tracker_connections': [list(edge) for edge in self.tracker_connections]} if self.tracker_connections else {}),
            **({'object_geometry': self.object_geometry.model_dump(mode="json")} if self.object_geometry is not None else {}),
            "scale_reference_name": self.scale_reference_name,
            "segments": [s.to_cbor_message() for s in self.segments],
            "landmarks": [l.to_cbor_message() for l in self.landmarks],
            "connections": [list(edge) for edge in self.connections],
            "landmark_groups": [g.to_cbor_message() for g in self.landmark_groups],
            "landmark_connections": [
                g.to_cbor_message() for g in self.landmark_connections
            ],
        }


@dataclass(frozen=True, slots=True)
class ChannelBlock:
    """One index-keyed column block: kind + columns + data (packed float32
    little-endian bytes, columns by names, row-major). Row labels are the
    model's ordered segments/landmarks (index-keyed); tracker-keypoint channels
    carry their tracker names inline via names. camera_id is present
    only on per-camera overlay channels."""

    kind: ChannelKind
    columns: tuple[str, ...]
    data: bytes
    # One uint8 per entity: 0 unavailable, 1 current input, 2 predicted support,
    # 3 retained value. Model quantities remain model estimates in every case.
    sample_status: bytes | None = None
    status_labels: tuple[str, ...] | None = None
    camera_id: CameraIdString | None = None
    names: tuple[str, ...] | None = None
    # Full-resolution (rotated) image size of the channel's coordinate space,
    # carried on per-camera overlay channels so the consumer can scale overlay
    # points without depending on a calibration entry existing for the camera.
    image_size: tuple[int, int] | None = None

    def tensor_layout(
        self, *, entity_ids: tuple[str, ...] | None = None,
        source_identity: SourceIdentity | None = None,
    ) -> TensorLayout:
        """Resolve the same ordered axes as recording, with explicit wire precision.

        Channels without inline names require their model's authored entity IDs.
        The wire does not declare per-component units, so this adapter does not
        invent them. Producers supply source identity; camera channels require it
        so prepared selections cannot silently cross camera identities.
        """
        if self.camera_id is not None and (
            source_identity is None or source_identity.camera_id != self.camera_id
        ):
            raise ValueError("Channel requires source identity with its declared camera ID")
        if self.names is not None and entity_ids is not None and self.names != entity_ids:
            raise ValueError("Inline and model entity order disagree")
        resolved_names = self.names if self.names is not None else entity_ids
        if resolved_names is None:
            raise ValueError("Channel requires explicit model entity IDs")
        channel_layout = TensorLayout(
            axes=(
                AxisDefinition("entity_identity", resolved_names),
                AxisDefinition("component_identity", self.columns),
            ),
            dtype="<f4",
            channel_kind=str(self.kind),
            source_identity=source_identity,
        )
        expected_bytes = len(resolved_names) * len(self.columns) * channel_layout.dtype.itemsize
        if len(self.data) != expected_bytes:
            raise ValueError(f"Channel payload requires {expected_bytes} bytes, received {len(self.data)}")
        if self.sample_status is not None and len(self.sample_status) != len(resolved_names):
            raise ValueError('Temporal status requires one byte per entity')
        return channel_layout

    @classmethod
    def from_float32_rows(
        cls,
        *,
        kind: ChannelKind,
        columns: tuple[str, ...],
        rows: list[list[float]],
        camera_id: CameraIdString | None = None,
        names: tuple[str, ...] | None = None,
    ) -> "ChannelBlock":
        packed = bytearray()
        for row in rows:
            if len(row) != len(columns):
                raise ValueError("Channel row width must match declared components")
            packed += struct.pack(f"<{len(row)}f", *row)
        if names is not None and len(names) != len(rows):
            raise ValueError("Channel row count must match declared entity IDs")
        return cls(kind=kind, columns=tuple(columns), data=bytes(packed), camera_id=camera_id, names=names)


@dataclass(frozen=True, slots=True)
class ModelInstance:
    """One per-frame occurrence of a model.

    The model definition is dimensionless — its lengths are fractions of whatever its
    `scale_reference_name` says — so the INSTANCE is where a size lives. Two people are
    two instances of one model; a person and a charuco board are two models.

    Multiplying the model's `length_proportion`s by `fitted_scale_mm` gives this instance
    at rest; the per-frame `SEGMENT_LENGTHS` channel refines that segment by segment for
    the ones actually seen.
    """

    instance_id: int
    model_id: str
    channels: tuple[ChannelBlock, ...]
    # This occurrence's fitted size (mm) in the unit its model names — stature for a
    # human, square length for a board — or None while nothing has measured it. None is
    # not "assume a default"; it means this instance has no size yet.
    fitted_scale_mm: float | None = None


@dataclass(frozen=True, slots=True)
class TrackerObservation:
    """One tracker's per-frame observation: its keypoint channels. model_id names
    the model whose landmarks this tracker's keypoints hydrate; the keypoint->landmark
    mapping is deferred (the client already receives pre-hydrated landmarks).
    Generic keypoint tracking has model_id=None and declares its own connection groups.
    """

    tracker_id: str
    detector_type: str
    model_id: str | None
    channels: tuple[ChannelBlock, ...]
    connection_groups: tuple[ModelConnectionGroup, ...] = ()

    handedness: str | None = None

    def to_cbor_message(self) -> dict[str, Any]:
        return dict(tracker_id=self.tracker_id, detector_type=self.detector_type,
                    model_id=self.model_id, channels=self.channels,
                    **({"handedness": self.handedness} if self.handedness else {}),
                    **({'connection_groups': self.connection_groups} if self.connection_groups else {}))


# - Frame kind -

@dataclass(frozen=True, slots=True)
class FrameMessage:
    kind: ClassVar[MessageKind] = MessageKind.FRAME
    envelope: MessageEnvelope = field(default_factory=MessageEnvelope)
    frame_number: int = 0
    model_sequence: int = 0
    convention: CoordinateConvention = field(default_factory=CoordinateConvention)
    cameras: tuple[CalibratedCamera, ...] = ()
    models: tuple[ModelDefinition, ...] = ()
    instances: tuple[ModelInstance, ...] = ()
    trackers: tuple[TrackerObservation, ...] = ()
    image: bytes | bytearray | memoryview | None = None
    diagnostics: PipelineDiagnostics | None = None
    calibration_capture: CalibrationCaptureStatus | None = None
    calibration_check: CalibrationCheck | None = None
    """How well the calibration behind `cameras` fits. None until enough was seen of it."""


# - Append / telemetry kinds -

@dataclass(frozen=True, slots=True)
class LogRecord:
    name: str = ""
    msg: str | None = ""
    args: tuple[Any, ...] = ()
    levelname: str = ""
    levelno: int = 0
    pathname: str = ""
    filename: str = ""
    module: str = ""
    exc_info: str | None = None
    exc_text: str | None = None
    stack_info: str | None = None
    lineno: int = 0
    funcName: str = ""
    created: float = 0.0
    msecs: float = 0.0
    relativeCreated: float = 0.0
    thread: int = 0
    threadName: str = ""
    processName: str = ""
    process: int = 0
    delta_t: str = ""
    message: str = ""
    asctime: str = ""
    formatted_message: str = ""
    type: str = ""
    source: str = "server"

    def __post_init__(self) -> None:
        if type(self.thread) is not int or not 0 <= self.thread < 2**64:
            raise ValueError("Log thread ID must be an unsigned 64-bit integer")

    @classmethod
    def from_logging_dict(cls, record: dict[str, Any]) -> "LogRecord":
        known = {f.name for f in fields(cls)}
        kwargs = {key: value for key, value in record.items() if key in known}
        # The websocket log queue emits ``args`` as a list (the args are already
        # baked into the message); the frozen dataclass declares a tuple and
        # beartype enforces the hint strictly, so coerce it here.
        if "args" in kwargs and not isinstance(kwargs["args"], tuple):
            kwargs["args"] = tuple(kwargs["args"])
        return cls(**kwargs)


@dataclass(frozen=True, slots=True)
class LogMessage:
    kind: ClassVar[MessageKind] = MessageKind.LOG
    envelope: MessageEnvelope = field(default_factory=MessageEnvelope)
    record: LogRecord = field(default_factory=LogRecord)


@dataclass(frozen=True, slots=True)
class DetailedFramerate:
    mean_frame_duration_ms: float = 0.0
    mean_frames_per_second: float = 0.0
    frame_duration_max: float = 0.0
    frame_duration_min: float = 0.0
    frame_duration_mean: float = 0.0
    frame_duration_stddev: float = 0.0
    frame_duration_median: float = 0.0
    frame_duration_coefficient_of_variation: float = 0.0
    calculation_window_size: int = 0
    framerate_source: str = ""

    @classmethod
    def from_current_framerate(cls, framerate: CurrentFramerate) -> "DetailedFramerate":
        return cls(
            mean_frame_duration_ms=float(framerate.mean_frame_duration_ms),
            mean_frames_per_second=float(framerate.mean_frames_per_second),
            frame_duration_max=float(framerate.frame_duration_max),
            frame_duration_min=float(framerate.frame_duration_min),
            frame_duration_mean=float(framerate.frame_duration_mean),
            frame_duration_stddev=float(framerate.frame_duration_stddev),
            frame_duration_median=float(framerate.frame_duration_median),
            frame_duration_coefficient_of_variation=float(framerate.frame_duration_coefficient_of_variation),
            calculation_window_size=int(framerate.calculation_window_size),
            framerate_source=str(framerate.framerate_source),
        )


@dataclass(frozen=True, slots=True)
class FramerateMessage:
    kind: ClassVar[MessageKind] = MessageKind.FRAMERATE
    envelope: MessageEnvelope = field(default_factory=MessageEnvelope)
    camera_group_id: CameraGroupIdString = ""
    backend_framerate: DetailedFramerate = field(default_factory=DetailedFramerate)
    frontend_framerate: DetailedFramerate = field(default_factory=DetailedFramerate)


@dataclass(frozen=True, slots=True)
class CameraGroupSnapshot:
    id: CameraGroupIdString = ""
    backend: str = "python"
    configs: dict[str, Any] = field(default_factory=dict)
    cameras: dict[CameraIdString, Any] = field(default_factory=dict)
    alive: bool = False
    recording_in_progress: bool = False
    paused: bool = False


@dataclass(frozen=True, slots=True)
class RealtimePipelineSnapshot:
    id: str = ""
    camera_group_id: CameraGroupIdString = ""
    camera_ids: tuple[CameraIdString, ...] = ()
    alive: bool = False
    board_only: bool = False
    """Only the calibration board is tracked, whatever the settings say: a calibration view is open somewhere."""
    ground_plane_set: bool = False
    """The user has set the ground plane for the next calibration."""


@dataclass(frozen=True, slots=True)
class CaptureSnapshot:
    """A recording that ends in more than a set of videos: whoever stops it has to stop it as what it is."""

    kind: str
    recording_name: str
    recording_path: str
    started_at: float
    """Seconds since 1970, by the server's clock."""


@dataclass(frozen=True, slots=True)
class AppStateSnapshot:
    camera_groups: dict[CameraGroupIdString, CameraGroupSnapshot] = field(default_factory=dict)
    realtime_pipelines: tuple[RealtimePipelineSnapshot, ...] = ()
    capture: CaptureSnapshot | None = None

    @classmethod
    def from_state_dict(cls, state: dict[str, Any]) -> "AppStateSnapshot":
        camera_groups = {
            CameraGroupIdString(group_id): CameraGroupSnapshot(
                id=CameraGroupIdString(group.get("id", group_id)),
                backend=str(group.get("backend", "python")),
                configs=dict(group.get("configs", {})),
                cameras=dict(group.get("cameras", {})),
                alive=bool(group.get("alive", False)),
                recording_in_progress=bool(group.get("recording_in_progress", False)),
                paused=bool(group.get("paused", False)),
            )
            for group_id, group in state.get("camera_groups", {}).items()
        }
        realtime_pipelines = tuple(
            RealtimePipelineSnapshot(
                id=str(pipeline.get("id", "")),
                camera_group_id=CameraGroupIdString(pipeline.get("camera_group_id", "")),
                camera_ids=tuple(CameraIdString(c) for c in pipeline.get("camera_ids", ())),
                alive=bool(pipeline.get("alive", False)),
                board_only=bool(pipeline.get("board_only", False)),
                ground_plane_set=bool(pipeline.get("ground_plane_set", False)),
            )
            for pipeline in state.get("realtime_pipelines", [])
        )
        capture = state.get("capture")
        return cls(camera_groups=camera_groups, realtime_pipelines=realtime_pipelines,
                   capture=CaptureSnapshot(**capture) if capture is not None else None)


@dataclass(frozen=True, slots=True)
class AppStateMessage:
    kind: ClassVar[MessageKind] = MessageKind.APP_STATE
    envelope: MessageEnvelope = field(default_factory=MessageEnvelope)
    server_pid: int = 0
    state: AppStateSnapshot = field(default_factory=AppStateSnapshot)
    mediapipe_unavailable_reason: str | None = None

    @classmethod
    def from_state_dict(cls, *, server_pid: int, state: dict[str, Any]) -> "AppStateMessage":
        from freemocap.system.tracker_capabilities import mediapipe_unavailable_reason
        # Clients count the time of a capture from its `started_at`, for which they need this clock.
        return cls(envelope=MessageEnvelope(timestamp=time.time()),
                   server_pid=server_pid, state=AppStateSnapshot.from_state_dict(state),
                   mediapipe_unavailable_reason=mediapipe_unavailable_reason())


@dataclass(frozen=True, slots=True)
class ProgressMessage:
    kind: ClassVar[MessageKind] = MessageKind.PROGRESS
    snapshot: TaskRegistrySnapshot
    envelope: MessageEnvelope = field(default_factory=MessageEnvelope)


# - Serialization -

_CBOR_PASSTHROUGH_TYPES = (str, int, float, bool, bytes, bytearray)
# Deeply immutable static wire types reused across frames; cache their
# already-converted CBOR dict tree by object identity (holding a strong ref
# while cached so ids cannot be recycled) without altering the self-describing
# wire payload.
_CBOR_STATIC_TYPES = (
    CoordinateConvention,
    CalibratedCamera,
    ModelDefinition,
    ModelConnectionGroup,
)
_CBOR_STATIC_CACHE: dict[int, tuple[Any, Any]] = {}
_CBOR_STATIC_CACHE_MAX = 64


def _cbor_cached_static(value: Any) -> Any:
    key = id(value)
    entry = _CBOR_STATIC_CACHE.get(key)
    if entry is not None and entry[0] is value:
        return entry[1]
    encoded = _cbor_value(value.to_cbor_message())
    if len(_CBOR_STATIC_CACHE) >= _CBOR_STATIC_CACHE_MAX:
        _CBOR_STATIC_CACHE.clear()
    _CBOR_STATIC_CACHE[key] = (value, encoded)
    return encoded


def _cbor_value(value: Any) -> Any:
    """Recursively convert a value to its CBOR-encodable form, respecting each
    dataclass's to_cbor_message() method where present."""
    if value is None:
        return None
    value_type = type(value)
    if value_type in _CBOR_PASSTHROUGH_TYPES:
        return value
    if value_type in _CBOR_STATIC_TYPES:
        return _cbor_cached_static(value)
    if value_type is tuple or value_type is list:
        return [_cbor_value(v) for v in value]
    if value_type is dict:
        return {key: _cbor_value(v) for key, v in value.items()}
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, BaseModel):
        return value.model_dump(mode="json")
    if isinstance(value, (str, int, float, bool, bytes, bytearray)):
        return value
    if isinstance(value, memoryview):
        # A view over the camera-group's REUSED scratch buffer: it must be
        # snapshotted here (cbor2 would otherwise encode it as an array of
        # ints), which is also the view's lifetime guarantee — the underlying
        # bytes are overwritten by the next payload build.
        return bytes(value)
    if isinstance(value, (tuple, list)):
        return [_cbor_value(v) for v in value]
    if isinstance(value, dict):
        return {key: _cbor_value(v) for key, v in value.items()}
    if is_dataclass(value):
        serializer = getattr(value, "to_cbor_message", None)
        if callable(serializer):
            return _cbor_value(serializer())
        result: dict[str, Any] = {}
        for f in fields(value):
            v = getattr(value, f.name)
            if v is not None:
                result[f.name] = _cbor_value(v)
        return result
    serializer = getattr(value, "to_cbor_message", None)
    if callable(serializer):
        return serializer()
    raise TypeError(f"cannot encode {type(value).__name__}")


_CBOR_BYTES_CACHE: dict[Any, tuple[Any, bytes]] = {}
_CBOR_BYTES_CACHE_MAX = 64


def _cbor_map_header(length: int) -> bytes:
    if length < 24:
        return bytes((0xA0 | length,))
    if length < 256:
        return bytes((0xB8, length))
    if length < 65536:
        return struct.pack(">BH", 0xB9, length)
    return struct.pack(">BI", 0xBA, length)


def _is_cacheable_static_field(value: Any) -> bool:
    value_type = type(value)
    if value_type in _CBOR_STATIC_TYPES:
        return True
    if value_type is tuple and value:
        return all(type(item) in _CBOR_STATIC_TYPES for item in value)
    return False


def _cbor_cached_entry_bytes(key: str, value: Any) -> bytes:
    if type(value) is tuple:
        cache_key = (key, tuple(id(item) for item in value))
        entry = _CBOR_BYTES_CACHE.get(cache_key)
        if (
            entry is not None
            and len(entry[0]) == len(value)
            and all(a is b for a, b in zip(entry[0], value))
        ):
            return entry[1]
    else:
        cache_key = (key, id(value))
        entry = _CBOR_BYTES_CACHE.get(cache_key)
        if entry is not None and entry[0] is value:
            return entry[1]
    encoded = cbor2.dumps(key) + cbor2.dumps(_cbor_value(value))
    if len(_CBOR_BYTES_CACHE) >= _CBOR_BYTES_CACHE_MAX:
        _CBOR_BYTES_CACHE.clear()
    _CBOR_BYTES_CACHE[cache_key] = (value, encoded)
    return encoded


def encode_message(message: Message) -> bytes:
    """Serialize one message to CBOR bytes. Flattens the composed envelope
    (kind + version + timestamp + sequence) before the payload fields."""
    if not isinstance(message, Message):
        raise TypeError(f"{type(message).__name__} is not a Message (missing kind/envelope)")
    entries: list[tuple[str, Any, bool]] = [
        ("kind", message.kind.value, False),
        ("version", message.envelope.version, False),
        ("timestamp", message.envelope.timestamp, False),
        ("sequence", message.envelope.sequence, False),
    ]
    has_static = False
    for f in fields(message):
        if f.name in ("kind", "envelope"):
            continue
        value = getattr(message, f.name)
        if value is not None:
            is_static = _is_cacheable_static_field(value)
            has_static = has_static or is_static
            entries.append((f.name, value, is_static))

    if not has_static:
        return cbor2.dumps({key: _cbor_value(value) for key, value, _ in entries})

    parts: list[bytes] = [_cbor_map_header(len(entries))]
    pending: dict[str, Any] = {}

    def flush_pending() -> None:
        if not pending:
            return
        chunk = cbor2.dumps(pending)
        hdr_len = len(_cbor_map_header(len(pending)))
        parts.append(chunk[hdr_len:])
        pending.clear()

    for key, value, is_static in entries:
        if is_static:
            flush_pending()
            parts.append(_cbor_cached_entry_bytes(key, value))
        else:
            pending[key] = _cbor_value(value)
    flush_pending()
    return b"".join(parts)
