"""Vectorized One Euro SLERP smoother for segment orientations (wxyz quaternions)."""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
from skellyforge.core.skeleton.pose.pose_tensor import PoseTensor


def _slerp_batch(q0: np.ndarray, q1: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    """Batch SLERP from unit quaternions `q0` to `q1` (same hemisphere) by `alpha`."""
    dots = np.clip(np.sum(q0 * q1, axis=-1), -1.0, 1.0)
    neg = dots < 0.0
    if np.any(neg):
        q1 = q1.copy()
        q1[neg] = -q1[neg]
        dots = np.abs(dots)

    close = dots > 0.9995
    out = np.empty_like(q0)
    if np.any(close):
        a = alpha[close, None]
        blended = (1.0 - a) * q0[close] + a * q1[close]
        out[close] = blended / np.linalg.norm(blended, axis=-1, keepdims=True)
    far = ~close
    if np.any(far):
        theta = np.arccos(dots[far])
        sin_theta = np.sin(theta)
        a = alpha[far]
        w0 = np.sin((1.0 - a) * theta) / sin_theta
        w1 = np.sin(a * theta) / sin_theta
        blended = w0[:, None] * q0[far] + w1[:, None] * q1[far]
        out[far] = blended / np.linalg.norm(blended, axis=-1, keepdims=True)
    return out


@dataclass
class QuaternionPoseSmoother:
    """Causal One Euro angular filter over segment world orientations."""

    min_cutoff_hz: float = 2.5
    beta: float = 1.5
    d_cutoff_hz: float = 1.0
    gap_reset_s: float = 0.35
    _quaternions: np.ndarray | None = field(default=None, init=False, repr=False)
    _speeds: np.ndarray | None = field(default=None, init=False, repr=False)
    _times: np.ndarray | None = field(default=None, init=False, repr=False)
    _segment_names: tuple[str, ...] = field(default=(), init=False, repr=False)

    def reset(self) -> None:
        self._quaternions = None
        self._speeds = None
        self._times = None
        self._segment_names = ()

    def apply(
        self,
        *,
        poses: PoseTensor,
        timestamp_s: float,
        reliability_weights: np.ndarray | None = None,
    ) -> PoseTensor:
        if not np.isfinite(timestamp_s):
            return poses
        count = len(poses.segment_names)
        if self._quaternions is None or self._segment_names != poses.segment_names:
            self._segment_names = poses.segment_names
            self._quaternions = np.full((count, 4), np.nan, dtype=np.float64)
            self._speeds = np.zeros(count, dtype=np.float64)
            self._times = np.full(count, np.nan, dtype=np.float64)

        present = poses.segment_present[0]
        raw = poses.orientations[0]
        initialized = np.isfinite(self._times)
        elapsed = timestamp_s - self._times
        fresh = present & (~initialized | (elapsed <= 0.0) | (elapsed > self.gap_reset_s))
        active = present & ~fresh

        if np.any(fresh):
            self._quaternions[fresh] = raw[fresh]
            self._speeds[fresh] = 0.0
            self._times[fresh] = timestamp_s

        if not np.any(active):
            return poses

        dt = elapsed[active]
        q_prev = self._quaternions[active]
        q_raw = raw[active]
        dots = np.clip(np.abs(np.sum(q_prev * q_raw, axis=-1)), 0.0, 1.0)
        angle = 2.0 * np.arccos(dots)
        raw_speed = angle / dt

        d_factor = 2.0 * np.pi * self.d_cutoff_hz * dt
        d_alpha = d_factor / (1.0 + d_factor)
        filtered_speed = self._speeds[active] + d_alpha * (raw_speed - self._speeds[active])
        self._speeds[active] = filtered_speed

        min_cut = np.full(dt.shape, self.min_cutoff_hz, dtype=np.float64)
        if reliability_weights is not None:
            w = np.clip(reliability_weights[active], 0.0, 1.0)
            min_cut *= 0.35 + 0.65 * w

        cutoff = min_cut + self.beta * filtered_speed
        factor = 2.0 * np.pi * cutoff * dt
        alpha = factor / (1.0 + factor)
        smoothed = _slerp_batch(q_prev, q_raw, alpha)

        self._quaternions[active] = smoothed
        self._times[active] = timestamp_s

        updated = poses.copy_owned(writable=True)
        updated.orientations[0, active] = smoothed
        return updated
