from pydantic import BaseModel, ConfigDict, Field
from skellyforge.core.skeleton.pose.scale_tensor import SegmentScaleMode
from freemocap.core.reconstruction.reference_transform import ReferenceTransform

from freemocap.core.tasks.mocap.realtime_filtering.realtime_filter_config import RealtimeFilterConfig
from freemocap.core.tasks.triangulation.helpers.triangulation_config import TriangulationConfig
from freemocap.core.tasks.calibration.camera_matching.matching_models import CameraMatchingConfig


class RealtimeAggregatorNodeConfig(BaseModel):
    model_config = ConfigDict(extra='forbid', validate_assignment=True)
    anchor_segment_name: str = Field(default="weighted", min_length=1,
        description="Human anchor mode: 'weighted' for reliability-weighted placement, or a segment name to pin.")
    segment_scale_mode: SegmentScaleMode = Field(default="bounded_symmetric",
        description="How segment lengths are scaled: 'bounded_symmetric', 'proportional', or 'individual'.")
    anisotropic_segment_scaling: bool = Field(default=True,
        description="Fit per-axis (X, Y, Z) scales for multi-axis segments (torso, pelvis, skull) while keeping limbs isotropic.")
    reference_transform: ReferenceTransform | None = None
    camera_matching: CameraMatchingConfig = Field(default_factory=CameraMatchingConfig)
    calibration_toml_path: str | None = Field(
        default=None,
        description="Path to calibration TOML. If None, the most-recent successful calibration is used (and hot-reloaded).",
    )
    calibration_required: bool = Field(
        default=True,
        description="Stop when the calibration cannot be read, instead of going on without it.",
    )
    triangulation_enabled: bool = True
    center_of_mass_enabled: bool = True
    skeleton_fitting_enabled: bool = False

    realtime_filter_config: RealtimeFilterConfig = Field(default_factory=RealtimeFilterConfig)
    triangulation_config: TriangulationConfig = Field(default_factory=TriangulationConfig)
