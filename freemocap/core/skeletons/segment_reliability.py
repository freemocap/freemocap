"""Per-segment reliability weights, anatomical length gating, and adaptive reprojection cutoff."""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field

import numpy as np
from skellyforge.core.skeleton.pose.pose_tensor import PoseTensor, SolutionCode
from skellyforge.core.skeleton.pose.scale_tensor import ScaleTensor
from skellyforge.core.skeleton.skeleton_definition import SkeletonDefinition

from freemocap.core.tasks.triangulation.helpers.reprojection_diagnostics import (
    NamedReprojectionDiagnostics,
)

WEIGHTED_ANCHOR_MODE = "weighted"
MIN_OBSERVATION_WEIGHT = 0.02
DEFAULT_REPROJECTION_SCALE_PX = 8.0
DEFAULT_MIN_LENGTH_RATIO = 0.35
DEFAULT_MAX_LENGTH_RATIO = 2.0
HEALTHY_RELATIVE_LENGTH_ERROR = 0.08
ANATOMICAL_HALF_TRUST_ERROR = 0.08
ADAPTIVE_MIN_SAMPLES = 30
ADAPTIVE_WINDOW_SAMPLES = 256
ADAPTIVE_MIN_CUTOFF_PX = 10.0
ADAPTIVE_SIGMA_FLOOR_PX = 1.5
ADAPTIVE_SIGMA_MULTIPLIER = 6.0


def resolve_anchor_segment_name(anchor_segment_name: str | None) -> str | None:
    """Map UI/config `'weighted'` or `None` to unpinned reliability-weighted mode."""
    if anchor_segment_name is None or anchor_segment_name == WEIGHTED_ANCHOR_MODE:
        return None
    return anchor_segment_name


def keypoint_reprojection_stats(
    *,
    point_names: tuple[str, ...],
    diagnostics: Sequence[NamedReprojectionDiagnostics],
) -> tuple[np.ndarray, np.ndarray]:
    """Return `(rms_error_px, contributing_views)` aligned to `point_names`."""
    count = len(point_names)
    rms_errors = np.full(count, np.nan, dtype=np.float64)
    view_counts = np.zeros(count, dtype=np.int32)
    if not diagnostics or not count:
        return rms_errors, view_counts
    lookup = {name: idx for idx, name in enumerate(point_names)}
    for diag in diagnostics:
        errors = diag.values.errors
        if errors.ndim == 3:
            errors = errors[:, -1, :]
            observed = diag.values.observed[:, -1, :]
            reconstructed = diag.values.reconstructed[:, -1, :]
            weights = diag.values.weights[:, -1, :]
        else:
            observed = diag.values.observed
            reconstructed = diag.values.reconstructed
            weights = diag.values.weights
        valid = observed & reconstructed & (weights > 0.0) & np.isfinite(errors)
        sq = np.where(valid, errors * errors, 0.0)
        views = valid.sum(axis=0)
        has_views = views > 0
        rms = np.full(len(diag.point_names), np.nan, dtype=np.float64)
        rms[has_views] = np.sqrt(sq[:, has_views].sum(axis=0) / views[has_views])
        for src_idx, name in enumerate(diag.point_names):
            dst_idx = lookup.get(name)
            if dst_idx is not None and has_views[src_idx]:
                rms_errors[dst_idx] = rms[src_idx]
                view_counts[dst_idx] = int(views[src_idx])
    return rms_errors, view_counts


def keypoint_quality_from_diagnostics(
    *,
    point_names: tuple[str, ...],
    diagnostics: Sequence[NamedReprojectionDiagnostics],
    error_scale_px: float = DEFAULT_REPROJECTION_SCALE_PX,
) -> np.ndarray:
    """Convert per-keypoint reprojection error and view count into `[0, 1]` quality scores."""
    rms_errors, view_counts = keypoint_reprojection_stats(
        point_names=point_names,
        diagnostics=diagnostics,
    )
    scale = max(float(error_scale_px), 1.0)
    quality = np.ones(len(point_names), dtype=np.float64)
    has_diag = np.isfinite(rms_errors) & (view_counts > 0)
    if np.any(has_diag):
        reproj_q = 1.0 / (1.0 + (rms_errors[has_diag] / scale) ** 2)
        views = view_counts[has_diag]
        view_q = np.where(views >= 3, 1.0, np.where(views == 2, 0.65, 0.2))
        quality[has_diag] = np.clip(reproj_q * view_q, 0.0, 1.0)
    return quality


@dataclass
class SegmentReliabilityTracker:
    """Per-segment smoothed reliability weights and anatomical length-residual gating."""

    segment_names: tuple[str, ...]
    template_lengths: np.ndarray
    measured_segments: np.ndarray
    segment_landmark_indices: tuple[np.ndarray, ...]
    alpha_down: float = 0.35
    alpha_up: float = 0.12
    min_length_ratio: float = DEFAULT_MIN_LENGTH_RATIO
    max_length_ratio: float = DEFAULT_MAX_LENGTH_RATIO
    _smoothed_weights: np.ndarray = field(init=False, repr=False)
    _initialized: np.ndarray = field(init=False, repr=False)

    def __post_init__(self) -> None:
        self._smoothed_weights = np.ones(len(self.segment_names), dtype=np.float64)
        self._initialized = np.zeros(len(self.segment_names), dtype=bool)

    @classmethod
    def from_skeleton(
        cls,
        *,
        skeleton: SkeletonDefinition,
        landmark_names: tuple[str, ...],
        measured_segment_names: frozenset[str],
    ) -> "SegmentReliabilityTracker":
        segment_names = tuple(skeleton.segments)
        landmark_indices = {name: idx for idx, name in enumerate(landmark_names)}
        template_lengths = np.asarray(
            [skeleton.segments[name].length for name in segment_names], dtype=np.float64
        )
        measured = np.asarray(
            [name in measured_segment_names for name in segment_names], dtype=bool
        )
        defining_indices: list[np.ndarray] = []
        for name in segment_names:
            seg = skeleton.segments[name]
            names: list[str] = []
            if seg.observation_frame is not None:
                names.extend(seg.observation_frame.point_names)
            names.append(seg.frame_definition.origin_point_name)
            names.append(seg.frame_definition.primary_point_name)
            if seg.supports_rigid_fit:
                names.extend(seg.landmarks.keys())
            unique_idx = sorted(
                {landmark_indices[lm] for lm in names if lm in landmark_indices}
            )
            defining_indices.append(np.asarray(unique_idx, dtype=np.intp))
        return cls(
            segment_names=segment_names,
            template_lengths=template_lengths,
            measured_segments=measured,
            segment_landmark_indices=tuple(defining_indices),
        )

    def reset(self) -> None:
        self._smoothed_weights.fill(1.0)
        self._initialized.fill(False)

    def relative_length_errors(
        self,
        *,
        poses: PoseTensor,
        fit: ScaleTensor | None,
    ) -> np.ndarray:
        """Compute `|measured_length - ref_length| / ref_length` for frame 0."""
        errors = np.full(len(self.segment_names), np.nan, dtype=np.float64)
        if fit is None:
            return errors
        ref = fit.segment_lengths
        valid = (
            poses.segment_present[0]
            & self.measured_segments
            & np.isfinite(poses.scale_estimates[0])
            & np.isfinite(ref)
            & (ref > 0.0)
        )
        if np.any(valid):
            measured = poses.scale_estimates[0, valid] * self.template_lengths[valid]
            errors[valid] = np.abs(measured - ref[valid]) / ref[valid]
        return errors

    def gate_length_outliers(
        self,
        *,
        poses: PoseTensor,
        fit: ScaleTensor | None,
    ) -> tuple[PoseTensor, np.ndarray]:
        """Drop measured segments whose instantaneous length violates anatomy."""
        rel_errors = self.relative_length_errors(poses=poses, fit=fit)
        if fit is None:
            return poses, rel_errors
        ref = fit.segment_lengths
        valid = (
            poses.segment_present[0]
            & self.measured_segments
            & np.isfinite(poses.scale_estimates[0])
            & np.isfinite(ref)
            & (ref > 0.0)
        )
        outliers = np.zeros(len(self.segment_names), dtype=bool)
        if np.any(valid):
            ratio = (poses.scale_estimates[0, valid] * self.template_lengths[valid]) / ref[valid]
            outliers[valid] = (ratio < self.min_length_ratio) | (ratio > self.max_length_ratio)
        if not np.any(outliers):
            return poses, rel_errors
        gated = poses.copy_owned(writable=True)
        gated.hydration_status[0, outliers] = 2
        gated.solution_codes[0, outliers] = SolutionCode.MISSING
        gated.origins[0, outliers] = np.nan
        gated.orientations[0, outliers] = np.nan
        gated.scale_estimates[0, outliers] = np.nan
        return gated, rel_errors

    def update_weights(
        self,
        *,
        present: np.ndarray,
        segment_status: np.ndarray,
        landmark_quality: np.ndarray | None,
        relative_length_errors: np.ndarray,
    ) -> np.ndarray:
        """Compute smoothed per-segment observation weights of shape `(1, S)`."""
        count = len(self.segment_names)
        upstream_q = np.ones(count, dtype=np.float64)
        if landmark_quality is not None:
            for seg_idx, lm_idx in enumerate(self.segment_landmark_indices):
                if not present[seg_idx] or lm_idx.size == 0:
                    continue
                vals = landmark_quality[lm_idx]
                finite = vals[np.isfinite(vals)]
                if finite.size:
                    upstream_q[seg_idx] = float(finite.min())

        anatomical_q = np.ones(count, dtype=np.float64)
        has_err = np.isfinite(relative_length_errors)
        if np.any(has_err):
            anatomical_q[has_err] = 1.0 / (
                1.0 + (relative_length_errors[has_err] / ANATOMICAL_HALF_TRUST_ERROR) ** 2
            )

        status_q = np.where(
            segment_status == 1,
            1.0,
            np.where(segment_status == 2, 0.35, 0.15),
        )
        raw = np.clip(upstream_q * anatomical_q * status_q, MIN_OBSERVATION_WEIGHT, 1.0)

        active = present.astype(bool)
        first = active & ~self._initialized
        self._smoothed_weights[first] = raw[first]
        self._initialized[first] = True

        updating = active & ~first
        if np.any(updating):
            alpha = np.where(
                raw[updating] < self._smoothed_weights[updating],
                self.alpha_down,
                self.alpha_up,
            )
            self._smoothed_weights[updating] += alpha * (
                raw[updating] - self._smoothed_weights[updating]
            )
        self._smoothed_weights = np.clip(self._smoothed_weights, MIN_OBSERVATION_WEIGHT, 1.0)
        return self._smoothed_weights[None, :].copy()


class AdaptiveReprojectionGate:
    """Self-calibrating reprojection cutoff driven by anatomically healthy segments."""

    def __init__(self, *, window_samples: int = ADAPTIVE_WINDOW_SAMPLES) -> None:
        self._window_samples = int(window_samples)
        self._samples = np.empty(0, dtype=np.float64)

    def reset(self) -> None:
        self._samples = np.empty(0, dtype=np.float64)

    def observe(
        self,
        *,
        healthy_keypoint_errors_px: np.ndarray,
    ) -> None:
        finite = healthy_keypoint_errors_px[np.isfinite(healthy_keypoint_errors_px) & (healthy_keypoint_errors_px >= 0.0)]
        if finite.size == 0:
            return
        combined = np.concatenate((self._samples, finite))
        if combined.size > self._window_samples:
            combined = combined[-self._window_samples :]
        self._samples = combined

    @property
    def sample_count(self) -> int:
        return int(self._samples.size)

    @property
    def noise_scale_px(self) -> float:
        if self._samples.size < ADAPTIVE_MIN_SAMPLES:
            return DEFAULT_REPROJECTION_SCALE_PX
        median = float(np.median(self._samples))
        return max(3.0, 2.0 * median)

    def effective_cutoff_px(self, *, ceiling_px: float) -> float:
        ceiling = float(ceiling_px)
        if self._samples.size < ADAPTIVE_MIN_SAMPLES:
            return ceiling
        median = float(np.median(self._samples))
        mad = float(np.median(np.abs(self._samples - median)))
        sigma = max(1.4826 * mad, ADAPTIVE_SIGMA_FLOOR_PX)
        floor = min(ADAPTIVE_MIN_CUTOFF_PX, ceiling)
        return float(np.clip(median + ADAPTIVE_SIGMA_MULTIPLIER * sigma, floor, ceiling))


def observe_healthy_frame_errors(
    *,
    gate: AdaptiveReprojectionGate,
    residual: np.ndarray,
    reference: np.ndarray,
    point_names: tuple[str, ...],
    diagnostics: Sequence[NamedReprojectionDiagnostics],
) -> None:
    """Update the adaptive reprojection gate when at least two segments are anatomically healthy."""
    valid = np.isfinite(residual) & np.isfinite(reference) & (reference > 0.0)
    if not np.any(valid):
        return
    healthy_count = int(np.sum(np.abs(residual[valid]) / reference[valid] <= HEALTHY_RELATIVE_LENGTH_ERROR))
    if healthy_count < 2:
        return
    rms_errors, view_counts = keypoint_reprojection_stats(
        point_names=point_names,
        diagnostics=diagnostics,
    )
    gate.observe(healthy_keypoint_errors_px=rms_errors[view_counts >= 2])
