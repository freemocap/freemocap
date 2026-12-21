"""Run a SkellyTracker pipeline with the interface and the point names of the legacy `Tracker`.

The rest of Core reads observations in the names of `tracker_profile(detector_type)`. This module renames the
points of a pipeline to those names, so mappings, streaming and saved recordings are the same for both engines.
"""
from collections.abc import Mapping
from functools import cache
import logging
from typing import Any, Literal

import numpy as np
from numpy.typing import NDArray
from pydantic import BaseModel, ConfigDict, Field
from skellytracker.core import TrackerConfig
from skellytracker.core.data_primitives.bounding_box import BoundingBox
from skellytracker.core.data_primitives.keypoints import Keypoints
from skellytracker.core.data_primitives.observation import Observation, StageObservation
from skellytracker.core.data_primitives.tracked_hand import TrackedHand
from skellytracker.core.io.tracker_profiles import tracker_profile

from freemocap.core.tracking.execution_providers import ModelProviderStatus

logger = logging.getLogger(__name__)

PipelineName = Literal["standard", "high_res", "mediapipe", "hands"]

# The pipeline of SkellyTracker, and the legacy preset that has the same points.
PIPELINES: dict[str, tuple[str, str]] = {
    "standard": ("yolox-rtmw-wholebody@skellytracker", "rtmpose"),
    "high_res": ("yolox-rtmw-wholebody-high-res@skellytracker", "rtmpose"),
    "mediapipe": ("mediapipe-holistic-tasks@skellytracker", "mediapipe"),
    "hands": ("mediapipe-hands-tasks@skellytracker", "mediapipe_hands"),
}
BOARD_STAGE = "charuco"
HAND_SIDES = ("left", "right")


class PipelineSelection(BaseModel):
    """The user's choice of a pipeline. A config with no selection uses the legacy tracker."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    pipeline: PipelineName = "standard"
    execution_provider: str | None = Field(default=None, description="EP key of SkellyTracker. None selects the best one.")
    device: str | None = Field(default=None, description="GPU key of SkellyTracker. None selects the GPU.")
    confidence_threshold: float = Field(
        default=0.5, ge=0, le=1,
        description="An RTMW point with a lower score is missing. The score is calibrated: 0.5 is even odds.")

    @property
    def detector_type(self) -> str:
        return PIPELINES[self.pipeline][1]


# RTMW numbers the joints of each finger from its base. MediaPipe names them.
_RTMW_FINGERS = {
    "thumb": ("thumb", ("cmc", "mcp", "ip", "tip")),
    **{old: (new, ("mcp", "pip", "dip", "tip")) for old, new in (
        ("forefinger", "index_finger"), ("middle_finger", "middle_finger"),
        ("ring_finger", "ring_finger"), ("pinky_finger", "pinky"))},
}


def _rtmw_pipeline_names() -> dict[str, str]:
    """Legacy RTMW point name -> the name of the same point in the pipeline output."""
    hands = {f"{side}_hand_root": f"{side}_hand/wrist" for side in HAND_SIDES}
    for side in HAND_SIDES:
        for old, (new, joints) in _RTMW_FINGERS.items():
            hands |= {f"{side}_hand_{old}{number}": f"{side}_hand/{new}_{joint}" for number, joint in enumerate(joints, 1)}
    faces = {f"face_{number:04d}": f"face/face-{number}" for number in range(68)}
    return hands | faces


@cache
def _selection(stage_names: tuple[str, ...], pipeline_names: tuple[str, ...], detector_type: str) -> NDArray[np.intp]:
    """The row of the pipeline output for each legacy point. An unknown name raises KeyError when the run starts."""
    rows = {name: row for row, name in enumerate(pipeline_names)}
    renamed = _rtmw_pipeline_names() if detector_type == "rtmpose" else {}
    indices = []
    for name in stage_names:
        group = next((side for side in ("left_hand", "right_hand", "face") if name.startswith(f"{side}_")), "body")
        point = name if group in ("body", "face") else name.removeprefix(f"{group}_")
        indices.append(rows[renamed.get(name, f"{group}/{point}")])
    return np.asarray(indices, dtype=np.intp)


def _stage_keypoints(value: Any, names: tuple[str, ...], detector_type: str, min_score: float) -> Keypoints:
    """Row 0, the one person, in the legacy names. A missing point is NaN with visibility 0."""
    if not value.present[0]:
        return Keypoints(names=names, xyz=np.full((len(names), 3), np.nan), visibility=np.zeros(len(names)))
    rows = _selection(names, tuple(value.point_names), detector_type)
    depth = np.zeros(len(names)) if value.z is None else value.z[0][rows]
    xyz = np.column_stack([value.xy[0][rows], depth]).astype(np.float64)
    visibility = value.score[0][rows].astype(np.float64)
    missing = (visibility < min_score) | ~np.isfinite(xyz[:, :2]).all(axis=1)
    xyz[missing], visibility[missing] = np.nan, 0.0
    return Keypoints(names=names, xyz=xyz, visibility=visibility)


def _hands_stage(value: Any) -> StageObservation:
    hands = []
    for row in np.flatnonzero(value.present):
        depth = np.zeros(len(value.point_names)) if value.z is None else value.z[row]
        hands.append(TrackedHand(
            track_id=int(value.track_ids[row]), handedness=HAND_SIDES[int(value.side[row])],
            keypoints=Keypoints(names=tuple(name.split("/", 1)[1] for name in value.point_names),
                                xyz=np.column_stack([value.xy[row], depth]).astype(np.float64),
                                visibility=value.score[row].astype(np.float64))))
    return StageObservation(name="hands", hands=tuple(hands))


def stages_from_result(result: Mapping[str, Any], detector_type: str, min_score: float) -> dict[str, StageObservation]:
    """One camera's pipeline result as the stages that the legacy preset gives."""
    if detector_type == "mediapipe_hands":
        return {"hands": _hands_stage(result["hands"])}
    names = tracker_profile(detector_type).keypoint_names
    if detector_type == "mediapipe":
        return {"body": StageObservation(name="body", keypoints=_stage_keypoints(result["holistic"], names, detector_type, 0.0))}
    boxes, detected = [], result["boxes"]
    if detected.present[0]:
        limit = np.tile((result["image_width"], result["image_height"]), 2)
        boxes.append(BoundingBox(*(int(side) for side in np.clip(detected.xyxy[0], 0, limit)), float(detected.score[0])))
    return {"body": StageObservation(
        name="body", bounding_boxes=boxes, detector_ran=bool(detected.detector_ran[0]),
        keypoints=_stage_keypoints(result["wholebody"], names, detector_type, min_score))}


class PipelineTracker:
    """A pipeline run in the place of a `TrackerLease`. The board detector stays a legacy tracker stage on the CPU."""

    def __init__(self, *, selection: PipelineSelection, camera_ids: tuple[str, ...], live: bool, board: Any = None) -> None:
        from skellytracker.core.errors import EpUnavailableError, SessionCreationError, VRAMExhaustionError
        from skellytracker.core.pipelines import check_pipeline, load_pipeline, start_pipeline

        self.tracker = self
        self._selection = selection
        self._board = board
        self._sizes: dict[str, tuple[int, ...]] = {}
        config = load_pipeline(PIPELINES[selection.pipeline][0])
        provider, options, device = (_execution(selection) if check_pipeline(config).needs_execution_provider
                                     else (None, None, None))

        def start(provider, options, device):
            return start_pipeline(config, camera_ids=list(camera_ids), running_mode="live" if live else "video",
                                  execution_provider=provider, ep_options=options, device=device)

        try:
            self._run = start(provider, options, device)
        except (EpUnavailableError, SessionCreationError, VRAMExhaustionError) as error:
            # An EP that the user chose by name must not change without a message.
            if selection.execution_provider is not None or provider in (None, "cpu"):
                raise
            logger.warning("Auto chose %s, which could not start (%s); tracking uses the CPU", provider, error)
            self._run = start("cpu", None, None)
        self.provider_status = tuple(
            ModelProviderStatus(node, selection.execution_provider, (str(model["execution_provider"]),))
            for node, model in self._run.models.items() if model.get("execution_provider"))

    def process_batch(self, *, images: dict[str, NDArray[np.uint8]], frame_number: int, states: dict,
                      timestamp_ms: int | None = None) -> tuple[dict[str, Observation], dict]:
        from skellytracker.core.pipelines import Frame

        frames = {camera: Frame(image, frame_index=frame_number, timestamp_ms=timestamp_ms) for camera, image in images.items()}
        self._sizes |= {camera: image.shape for camera, image in images.items()}
        if self._run.running_mode == "video":
            # A video run needs each camera on each call. A camera whose video failed gets an empty image.
            for camera in self._run.camera_ids:
                if camera not in frames:
                    shape = self._sizes.get(camera, next(iter(images.values())).shape)
                    frames[camera] = Frame(np.zeros(shape, np.uint8), frame_index=frame_number, timestamp_ms=timestamp_ms)
        results = self._run.process_batch(frames)
        observations = {
            camera: Observation(frame_number=frame_number, image_size=image.shape[:2], stages=stages_from_result(
                results[camera], self._selection.detector_type, self._selection.confidence_threshold))
            for camera, image in images.items()}
        if self._board is not None:
            boards, states = self._board.tracker.process_batch(
                images=images, frame_number=frame_number, states=states, timestamp_ms=timestamp_ms)
            for camera, board in boards.items():
                observations[camera].stages.update(board.stages)
        return observations, states

    def close(self) -> None:
        self._run.close()
        if self._board is not None:
            self._board.close()


def _execution(selection: PipelineSelection) -> tuple[str, dict[str, str] | None, str | None]:
    if selection.execution_provider is not None:
        return selection.execution_provider, None, selection.device
    from skellytracker.core import eps
    recommendation = eps.recommend("performance")
    chosen = recommendation.chosen
    return chosen.ep_key, dict(recommendation.options) or None, chosen.device_key


def board_only(config: TrackerConfig) -> TrackerConfig | None:
    """The board stage of a tracker config, for the legacy tracker that runs beside a pipeline."""
    stages = [stage for stage in config.stages if stage.name == BOARD_STAGE]
    return TrackerConfig(stages=stages) if stages else None
