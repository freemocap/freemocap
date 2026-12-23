"""Display-only upper-body torso fallback when hips drop out of view.

Runs after scale observation so inferred torso poses never feed dimension fitting.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
from skellyforge.core.data_tensors.channel_values import ChannelValues
from skellyforge.core.math.geometry.numeric_tolerances import MINIMUM_VECTOR_NORM
from skellyforge.core.math.geometry.rotation_quaternion import (
    rotation_matrices_to_quaternions,
    rotate_vector_pairs,
)
from skellyforge.core.math.geometry.spatial_vectors import UnitVector
from skellyforge.core.math.kinematics.coordinate_frame_ops import direction_pair_quaternions
from skellyforge.core.skeleton.pose.pose_tensor import PoseTensor, SolutionCode
from skellyforge.core.skeleton.pose.scale_tensor import ScaleTensor
from skellyforge.core.skeleton.skeleton_definition import SkeletonDefinition

_WORLD_UP = np.array([0.0, 0.0, 1.0], dtype=np.float64)
_PITCH_DECAY_TAU_S = 1.5


@dataclass
class _ClavicleSpec:
    segment_index: int
    acromion_index: int
    sc_local: np.ndarray
    local_primary_dir: np.ndarray
    primary_sign: float
    authored_length: float


@dataclass
class UpperBodyTorsoFallback:
    """Reconstructs `thoracic` (and clavicles) from shoulders when hips are occluded."""

    thoracic_index: int | None
    neck_index: int | None
    left_acromion_index: int | None
    right_acromion_index: int | None
    clavicles: tuple[_ClavicleSpec, ...]
    _last_thoracic_up: np.ndarray | None = field(default=None, init=False, repr=False)
    _last_observed_t: float | None = field(default=None, init=False, repr=False)

    @classmethod
    def from_skeleton(
        cls,
        *,
        skeleton: SkeletonDefinition,
        landmark_names: tuple[str, ...],
    ) -> "UpperBodyTorsoFallback":
        seg_indices = {name: idx for idx, name in enumerate(skeleton.segments)}
        lm_indices = {name: idx for idx, name in enumerate(landmark_names)}
        thoracic_idx = seg_indices.get("thoracic")
        clavicles: list[_ClavicleSpec] = []
        for side in ("left", "right"):
            clav_name = f"{side}_clavicle"
            sc_name = f"{side}_sternoclavicular"
            acr_name = f"{side}_acromion"
            if (
                clav_name in seg_indices
                and sc_name in skeleton.landmarks
                and acr_name in lm_indices
            ):
                seg = skeleton.segments[clav_name]
                primary_name = seg.frame_definition.primary_point_name
                local_vec = seg.landmarks[primary_name].local_position.array
                norm = float(np.linalg.norm(local_vec))
                sign = float(seg.frame_definition.primary_axis.sign)
                if norm >= MINIMUM_VECTOR_NORM:
                    clavicles.append(
                        _ClavicleSpec(
                            segment_index=seg_indices[clav_name],
                            acromion_index=lm_indices[acr_name],
                            sc_local=skeleton.landmarks[sc_name].local_position.array.copy(),
                            local_primary_dir=(sign * local_vec / norm).copy(),
                            primary_sign=sign,
                            authored_length=float(seg.length),
                        )
                    )
        return cls(
            thoracic_index=thoracic_idx,
            neck_index=lm_indices.get("neck_center"),
            left_acromion_index=lm_indices.get("left_acromion"),
            right_acromion_index=lm_indices.get("right_acromion"),
            clavicles=tuple(clavicles),
        )

    def reset(self) -> None:
        self._last_thoracic_up = None
        self._last_observed_t = None

    def apply(
        self,
        *,
        poses: PoseTensor,
        segment_status: np.ndarray,
        mapped: ChannelValues,
        fit: ScaleTensor | None,
        timestamp_s: float | None,
    ) -> tuple[PoseTensor, np.ndarray]:
        if self.thoracic_index is None or self.neck_index is None or fit is None:
            return poses, segment_status

        t_idx = self.thoracic_index
        if poses.segment_present[0, t_idx]:
            if segment_status[t_idx] == 1:
                up = rotate_vector_pairs(
                    quaternions=poses.orientations[0, t_idx : t_idx + 1],
                    vectors=_WORLD_UP[None, :],
                )[0]
                norm = float(np.linalg.norm(up))
                if norm >= MINIMUM_VECTOR_NORM:
                    self._last_thoracic_up = up / norm
                    self._last_observed_t = timestamp_s
            return self._fill_missing_clavicles(
                poses=poses, segment_status=segment_status, mapped=mapped, fit=fit
            )

        # Thoracic is missing: infer from shoulders + neck when available.
        if not mapped.entry_present[self.neck_index]:
            return poses, segment_status
        neck = mapped.data_values[self.neck_index]
        has_left = (
            self.left_acromion_index is not None
            and mapped.entry_present[self.left_acromion_index]
        )
        has_right = (
            self.right_acromion_index is not None
            and mapped.entry_present[self.right_acromion_index]
        )
        if not (has_left or has_right):
            return poses, segment_status

        # Spine up-axis: smoothly relax last observed thoracic up toward world +Z.
        z_axis = _WORLD_UP.copy()
        if self._last_thoracic_up is not None:
            if timestamp_s is not None and self._last_observed_t is not None and timestamp_s >= self._last_observed_t:
                blend = float(np.exp(-(timestamp_s - self._last_observed_t) / _PITCH_DECAY_TAU_S))
            else:
                blend = 0.0
            candidate = blend * self._last_thoracic_up + (1.0 - blend) * _WORLD_UP
            c_norm = float(np.linalg.norm(candidate))
            if c_norm >= MINIMUM_VECTOR_NORM:
                z_axis = candidate / c_norm

        if has_left and has_right:
            raw_x = mapped.data_values[self.right_acromion_index] - mapped.data_values[self.left_acromion_index]
        elif has_left:
            raw_x = neck - mapped.data_values[self.left_acromion_index]
        else:
            raw_x = mapped.data_values[self.right_acromion_index] - neck

        x_proj = raw_x - float(np.dot(raw_x, z_axis)) * z_axis
        x_norm = float(np.linalg.norm(x_proj))
        if x_norm < MINIMUM_VECTOR_NORM:
            return poses, segment_status
        x_axis = x_proj / x_norm
        y_axis = np.cross(z_axis, x_axis)
        y_norm = float(np.linalg.norm(y_axis))
        if y_norm < MINIMUM_VECTOR_NORM:
            return poses, segment_status
        y_axis /= y_norm

        rot_matrix = np.column_stack((x_axis, y_axis, z_axis))[None, :, :]
        quat = rotation_matrices_to_quaternions(matrices=rot_matrix)[0]
        thoracic_length = float(fit.segment_lengths[t_idx])
        thoracic_scale = float(fit.segment_scales[t_idx])
        if not np.isfinite(thoracic_length) or thoracic_length <= 0.0:
            return poses, segment_status

        updated_poses = poses.copy_owned(writable=True)
        updated_status = segment_status.copy()
        updated_poses.origins[0, t_idx] = neck - z_axis * thoracic_length
        updated_poses.orientations[0, t_idx] = quat
        updated_poses.scale_estimates[0, t_idx] = thoracic_scale
        updated_poses.hydration_status[0, t_idx] = 1
        updated_poses.solution_codes[0, t_idx] = SolutionCode.OBSERVATION_FRAME
        updated_status[t_idx] = 2

        return self._fill_missing_clavicles(
            poses=updated_poses,
            segment_status=updated_status,
            mapped=mapped,
            fit=fit,
            already_copied=True,
        )

    def _fill_missing_clavicles(
        self,
        *,
        poses: PoseTensor,
        segment_status: np.ndarray,
        mapped: ChannelValues,
        fit: ScaleTensor,
        already_copied: bool = False,
    ) -> tuple[PoseTensor, np.ndarray]:
        t_idx = self.thoracic_index
        if t_idx is None or not poses.segment_present[0, t_idx]:
            return poses, segment_status
        missing = [
            spec
            for spec in self.clavicles
            if not poses.segment_present[0, spec.segment_index]
            and mapped.entry_present[spec.acromion_index]
        ]
        if not missing:
            return poses, segment_status

        thoracic_origin = poses.origins[0, t_idx]
        thoracic_quat = poses.orientations[0, t_idx : t_idx + 1]
        thoracic_scale = float(fit.segment_scales[t_idx])
        if not np.isfinite(thoracic_scale) or thoracic_scale <= 0.0:
            return poses, segment_status

        updated_poses = poses if already_copied else poses.copy_owned(writable=True)
        updated_status = segment_status if already_copied else segment_status.copy()
        for spec in missing:
            sc_offset = rotate_vector_pairs(
                quaternions=thoracic_quat,
                vectors=(spec.sc_local * thoracic_scale)[None, :],
            )[0]
            sc_world = thoracic_origin + sc_offset
            disp = mapped.data_values[spec.acromion_index] - sc_world
            length = float(np.linalg.norm(disp))
            if not np.isfinite(length) or length < MINIMUM_VECTOR_NORM:
                continue
            target_dir = (spec.primary_sign * disp / length)[None, :]
            quat = direction_pair_quaternions(
                from_directions=UnitVector.from_prevalidated_array(array=spec.local_primary_dir[None, :]),
                to_directions=UnitVector.from_prevalidated_array(array=target_dir),
            )[0]
            c_idx = spec.segment_index
            updated_poses.origins[0, c_idx] = sc_world
            updated_poses.orientations[0, c_idx] = quat
            updated_poses.scale_estimates[0, c_idx] = length / spec.authored_length
            updated_poses.hydration_status[0, c_idx] = 1
            updated_poses.solution_codes[0, c_idx] = SolutionCode.DIRECTION
            updated_status[c_idx] = 2
        return updated_poses, updated_status
