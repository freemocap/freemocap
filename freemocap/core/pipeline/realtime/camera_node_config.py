from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator
from skellycam.core.ipc.process_management.managed_worker import WorkerMode
from skellytracker.core import TrackerConfig
from skellytracker.core.detectors.marker_detectors.charuco import (
    CharucoBoardDefinition,
)
from skellytracker.core.detectors.keypoint_detectors.mediapipe.mediapipe_model_manager import (
    MediapipePoseModelComplexity,
)

from freemocap.core.tracking.pipeline_tracker import PipelineSelection



# The one definition point for the default skeleton detector. Everything that
# needs "the detector we assume when none is running" reads this.
DEFAULT_DETECTOR_TYPE: Literal["rtmpose", "mediapipe", "rtmw_mediapipe_hands"] = "rtmpose"


def _charuco_tracker_config_for_board(board: CharucoBoardDefinition) -> TrackerConfig:
    from skellytracker.core.legacy.tracker.tracker_presets import charuco_tracker_config
    return charuco_tracker_config(board)

#TODO - JSM - Yee-ikes! this is awful and ugly and NEEDS FIXED

class CameraNodeConfig(BaseModel):
    model_config = ConfigDict(extra='forbid')
    worker_mode: WorkerMode = WorkerMode.PROCESS
    charuco_tracking_enabled: bool = True
    skeleton_tracking_enabled: bool = True
    detector_type: Literal["rtmpose", "mediapipe", "rtmw_mediapipe_hands", "rtmw_onnx_hands", "mediapipe_hands", "dlc"] = DEFAULT_DETECTOR_TYPE
    # A SkellyTracker pipeline tracks the person and sets detector_type. None uses the legacy tracker.
    tracking_pipeline: PipelineSelection | None = None
    dlc_model_path: str | None = None
    dlc_geometry_path: str | None = None
    dlc_confidence_threshold: float = Field(default=0.4, ge=0, le=1)
    # RTMW settings used by both rtmpose and rtmw_mediapipe_hands.
    rtmpose_model_name: Literal["rtmw-x-l_256x192", "rtmw-x-l_384x288", "rtmw-l-m_256x192"] = "rtmw-x-l_256x192"
    rtmpose_confidence_threshold: float = 0.4
    # MediaPipe config (only used when detector_type="mediapipe")
    mediapipe_model_complexity: MediapipePoseModelComplexity = MediapipePoseModelComplexity.LITE
    mediapipe_detection_confidence: float = 0.5
    mediapipe_presence_confidence: float = 0.5
    mediapipe_tracking_confidence: float = 0.5
    hand_count: Literal["one", "two", "unknown"] = "two"
    mediapipe_num_hands: Literal[2] = 2
    mediapipe_num_faces: int = 1
    charuco_board: CharucoBoardDefinition = Field(
        default_factory=CharucoBoardDefinition.create_letter_size_5x3
    )
    # Always rebuilt from charuco_board by _sync_charuco_tracker_config below.
    charuco_tracker_config: TrackerConfig | None = None
    # max_persons: we only support single-person tracking for now. Capping
    # detections to one crop per camera keeps the pose batch a fixed size
    # (N cameras), which prevents the ONNX Runtime GPU arena from growing on
    # frames with spurious detections (the cause of intermittent OOMs).
    skeleton_tracker_config: TrackerConfig | None = None

    # Confidence gating threshold — keypoints below this visibility score
    # have their xy NaN-ed before publication so triangulation skips them.
    # RTMPose visibility is the raw SIMCC peak clipped to [0, 1]; 0.4 clears the
    # measured no-person response band (person-free crops top out at ~0.33) while
    # keeping >=96% of visible keypoints. See RTMPoseDetectorConfig in
    # skellytracker's rtmpose/wholebody for the full measured distribution.
    # Kept permissive on purpose — triangulation rejects bad points by
    # reprojection error better than one view's confidence can.
    confidence_threshold: float = 0.4

    @property
    def skeleton_settings(self) -> tuple:
        """Settings consumed when constructing either live skeleton tracker."""
        return (self.tracking_pipeline, self.detector_type, self.rtmpose_model_name, self.rtmpose_confidence_threshold,
                self.mediapipe_model_complexity, self.mediapipe_detection_confidence,
                self.mediapipe_presence_confidence, self.mediapipe_tracking_confidence,
                self.hand_count, self.mediapipe_num_hands, self.mediapipe_num_faces, self.skeleton_tracker_config,
                self.dlc_model_path, self.dlc_confidence_threshold, self.dlc_geometry_path)

    def with_running_pipeline(self, running: "CameraNodeConfig") -> "CameraNodeConfig":
        """This config with the contents that the running pipeline started with: a file that the user saved since then waits for the next start."""
        new, old = self.tracking_pipeline, running.tracking_pipeline
        if new is None or old is None or new.pipeline != old.pipeline or new.used == old.used:
            return self
        return type(self).model_validate({**self.model_dump(round_trip=True, exclude={"skeleton_tracker_config"}),
                                          "tracking_pipeline": new.model_copy(update={"used": old.used})})

    @property
    def tracking2d_enabled(self) -> bool:
        return self.charuco_tracking_enabled or self.skeleton_tracking_enabled

    @model_validator(mode="after")
    def _sync_charuco_tracker_config(self) -> "CameraNodeConfig":
        """Keep charuco_tracker_config's board in sync with charuco_board.

        charuco_board is the field clients set; charuco_tracker_config is the
        full skellytracker TrackerConfig that downstream code (CameraNode,
        RealtimePipeline, posthoc video_node reprocessing) reads the board out
        of via stages[0].keypoint_detectors[0].board.
        """
        if self.tracking_pipeline is not None:
            self.tracking_pipeline = self.tracking_pipeline.resolved()
            self.detector_type = self.tracking_pipeline.detector_type
        expected_board = _charuco_tracker_config_for_board(self.charuco_board)
        if self.charuco_tracker_config is not None and self.charuco_tracker_config != expected_board:
            raise ValueError("charuco_tracker_config must match charuco_board")
        if self.charuco_tracker_config is None:
            self.charuco_tracker_config = expected_board
        from freemocap.core.tracking.tracker_factory import tracker_config_for_settings
        expected_tracker = tracker_config_for_settings(self)
        if self.skeleton_tracker_config is not None and self.skeleton_tracker_config != expected_tracker:
            raise ValueError("skeleton_tracker_config must match the selected tracking preset settings")
        if self.skeleton_tracker_config is None:
            self.skeleton_tracker_config = expected_tracker
        return self
