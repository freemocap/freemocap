"""Reconstruct one sample with the same prepared tensor calculations as recordings."""
from collections.abc import Mapping, Sequence
import numpy as np
from skellyforge.core.data_tensors.channel_values import ChannelValues
from skellyforge.core.data_tensors.data_tensor import _immutable_values
from freemocap.core.reconstruction.recording_pose_outputs import RecordingPoseOutputs
from freemocap.core.skeletons.reconstruction_state import SkeletonReconstructionState, FrozenModelScale
from freemocap.core.skeletons.segment_reliability import (
    DEFAULT_REPROJECTION_SCALE_PX,
    keypoint_quality_from_diagnostics,
    keypoint_quality_from_stats,
)
from freemocap.core.skeletons.skeleton_reconstruction import SkeletonReconstruction, ResidualValues, JointValues
from freemocap.core.skeletons.tracked_skeleton_bundle import TrackedSkeletonBundle
from freemocap.core.tasks.triangulation.helpers.reprojection_diagnostics import NamedReprojectionDiagnostics
from freemocap.core.types.channel_kind import ChannelKind


def reconstruct_skeleton(*, bundle: TrackedSkeletonBundle, state: SkeletonReconstructionState,
                         filtered_keypoints: Mapping[str, np.ndarray], compute_center_of_mass: bool,
                         observed_keypoints: ChannelValues | None = None, timestamp_s: float | None = None,
                         segment_retention_s: float = 0.0,
                         reprojection_diagnostics: Sequence[NamedReprojectionDiagnostics] = (),
                         reprojection_stats: tuple[np.ndarray, np.ndarray] | None = None,
                         reprojection_noise_scale_px: float = DEFAULT_REPROJECTION_SCALE_PX,
                         enable_length_gate: bool = True,
                         enable_torso_fallback: bool = True,
                         enable_orientation_smoothing: bool = True) -> SkeletonReconstruction | None:
    landmark_quality = None
    if reprojection_stats is not None:
        kp_quality = keypoint_quality_from_stats(
            rms_errors=reprojection_stats[0],
            view_counts=reprojection_stats[1],
            error_scale_px=reprojection_noise_scale_px,
        )
        mapped, landmark_quality = state.map_frame_with_quality(
            bundle=bundle, points=filtered_keypoints, keypoint_quality=kp_quality
        )
    elif reprojection_diagnostics:
        kp_quality = keypoint_quality_from_diagnostics(
            point_names=bundle.tracker_keypoint_names,
            diagnostics=reprojection_diagnostics,
            error_scale_px=reprojection_noise_scale_px,
        )
        mapped, landmark_quality = state.map_frame_with_quality(
            bundle=bundle, points=filtered_keypoints, keypoint_quality=kp_quality
        )
    else:
        mapped = state.map_frame(bundle=bundle, points=filtered_keypoints)
    if not mapped:
        if (
            state.pose_continuity is None
            or timestamp_s is None
            or not state.pose_continuity.has_active_retention(
                timestamp_s=timestamp_s, duration_s=segment_retention_s
            )
        ):
            return None
    poses = state.pose_geometry.recover_tensor(positions=mapped.data_values[None], landmark_present=mapped.entry_present[None])
    evidence_mapping = mapped
    evidence_poses = poses
    if observed_keypoints is not None and not np.array_equal(
            observed_keypoints.entry_present, ChannelValues.from_mapping(filtered_keypoints, component_names=('x', 'y', 'z')).entry_present):
        evidence_mapping = state.map_frame(bundle=bundle, points=observed_keypoints)
        evidence_poses = state.pose_geometry.recover_tensor(positions=evidence_mapping.data_values[None],
            landmark_present=evidence_mapping.entry_present[None])
    reference_fit = (state.scale_source.current_tensor() if isinstance(state.scale_source, FrozenModelScale)
                     and state.scale_source.has_model_scale else state.diagnostic_reference_fit)
    # Only current accepted inputs may update body dimensions.
    state.scale_source.observe_tensor(poses=evidence_poses)
    if bundle.anisotropic_segment_scaling and hasattr(state.scale_source, "observe_axis_scales"):
        state.scale_source.observe_axis_scales(
            poses=evidence_poses,
            landmark_names=evidence_mapping.names,
            landmark_positions=evidence_mapping.data_values[None],
            landmark_present=evidence_mapping.entry_present[None],
        )
    fit = state.scale_source.current_tensor() if state.scale_source.has_model_scale else None
    rel_errors = np.full(len(poses.segment_names), np.nan, dtype=np.float64)
    if bundle.model_id == "standard_human" and state.reliability_tracker is not None and fit is not None:
        if enable_length_gate:
            poses, rel_errors = state.reliability_tracker.gate_length_outliers(poses=poses, fit=fit)
        else:
            rel_errors = state.reliability_tracker.relative_length_errors(poses=poses, fit=fit)
    if state.roll_resolver is not None:
        poses = state.roll_resolver.resolve_tensor(poses=poses)
    segment_status = poses.segment_present[0].astype(np.uint8)
    if timestamp_s is not None:
        from freemocap.core.skeletons.pose_continuity import PoseContinuity
        if state.pose_continuity is None:
            state.pose_continuity = PoseContinuity()
        poses, segment_status = state.pose_continuity.apply(poses=poses,
            observed_present=evidence_poses.segment_present & poses.segment_present,
            timestamp_s=timestamp_s, duration_s=segment_retention_s)
    if enable_torso_fallback and state.torso_fallback is not None and fit is not None:
        poses, segment_status = state.torso_fallback.apply(
            poses=poses,
            segment_status=segment_status,
            mapped=mapped,
            fit=fit,
            timestamp_s=timestamp_s,
        )
    generated_support = bool(np.any(segment_status > 1))
    state.diagnostic_reference_fit = fit
    if state.pose_outputs is None or state.pose_outputs.compute_center_of_mass != compute_center_of_mass:
        state.pose_outputs = RecordingPoseOutputs(bundle=bundle, fit=None, compute_center_of_mass=compute_center_of_mass)
    outputs = state.pose_outputs
    outputs.configure_fit(fit=fit, reference_fit=reference_fit,
                          reference_kind='recording_fit' if isinstance(state.scale_source, FrozenModelScale) else 'prior_live_fit')
    reliability_weights = None
    if bundle.model_id == "standard_human" and state.reliability_tracker is not None:
        reliability_weights = state.reliability_tracker.update_weights(
            present=poses.segment_present[0],
            segment_status=segment_status,
            landmark_quality=landmark_quality,
            relative_length_errors=rel_errors,
        )
    if enable_orientation_smoothing and timestamp_s is not None and state.orientation_smoother is not None:
        poses = state.orientation_smoother.apply(
            poses=poses,
            timestamp_s=timestamp_s,
            reliability_weights=reliability_weights[0] if reliability_weights is not None else None,
        )
    observation_weights = reliability_weights if bundle.anchor_segment_name is None else None
    tensors = outputs.calculate(poses=poses, landmark_names=mapped.names,
        landmark_positions=mapped.data_values[None], landmark_present=mapped.entry_present[None],
        start_position=0, observation_weights=observation_weights)
    channels = {tensor.tensor_layout.channel_kind: tensor.immutable_copy() for tensor in tensors}

    def channel(kind):
        tensor = channels[kind]
        present = next(item.data_values[0] for item in tensor.companion_tensors if item.metadata_name == 'entry_presence')
        return ChannelValues(tensor.tensor_layout.axes[1].identifiers, tensor.data_values[0], _immutable_values(present.all(axis=-1)),
                             component_names=tensor.tensor_layout.axes[2].identifiers)

    residual = channels[ChannelKind.RIGID_BODY_RESIDUALS].data_values[0]
    angle_values = None
    if ChannelKind.JOINT_ANGLES in channels:
        angles = channel(ChannelKind.JOINT_ANGLES)
        angle_values = JointValues(angle_values=angles, definitions=outputs.joint_definitions)
    center = None
    if ChannelKind.DERIVED_POINTS in channels:
        center = channel(ChannelKind.DERIVED_POINTS).get('center_of_mass')
    return SkeletonReconstruction(model_id=bundle.model_id,
        segment_status=ChannelValues(poses.segment_names, segment_status, component_names=()).immutable_copy(),
        generated_support=generated_support,
        mapped_keypoints=channel(ChannelKind.MAPPED_KEYPOINTS_3D),
        landmarks=channel(ChannelKind.LANDMARKS_3D), segment_origins=channel(ChannelKind.SEGMENT_ORIGINS),
        segment_rotations_world=channel(ChannelKind.ROTATIONS_WORLD), segment_rotations_local=channel(ChannelKind.ROTATIONS_LOCAL),
        segment_lengths=ChannelValues(fit.segment_names, fit.segment_lengths, component_names=()).immutable_copy() if fit else ChannelValues.empty(component_names=()),
        segment_scales_xyz=ChannelValues(fit.segment_names, fit.segment_scales_xyz, component_names=('x', 'y', 'z')).immutable_copy() if fit else ChannelValues.empty(component_names=('x', 'y', 'z')),
        fitted_scale_mm=fit.fitted_scale if fit else None, joint_angles=angle_values, center_of_mass=center,
        rigid_body_residuals=ResidualValues(names=outputs.names, measured=residual[:, 0], residual=residual[:, 1],
            reference=outputs.residuals.reference_lengths.copy(), reference_kind=outputs.residuals.reference_kind))
