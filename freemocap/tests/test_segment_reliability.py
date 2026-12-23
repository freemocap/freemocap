"""Tests for reliability-weighted anchoring, length-residual gating, and adaptive reprojection cutoff."""
from dataclasses import replace

import numpy as np

from freemocap.core.skeletons.reconstruct_skeleton import reconstruct_skeleton
from freemocap.core.skeletons.segment_reliability import (
    ADAPTIVE_MIN_SAMPLES,
    AdaptiveReprojectionGate,
    observe_healthy_frame_errors,
    resolve_anchor_segment_name,
)
from freemocap.core.skeletons.standard_human_skeleton import build_standard_human_bundle
from freemocap.core.tasks.triangulation.helpers.reprojection_diagnostics import (
    NamedReprojectionDiagnostics,
    ReprojectionDiagnostics,
)
from freemocap.tests.test_hand_reconstruction_contract import tracked_hands
from freemocap.tests.test_trajectory_products import state_for


def _make_diagnostics(point_names: tuple[str, ...], per_point_error: dict[str, tuple[float, int]]) -> tuple[NamedReprojectionDiagnostics, ...]:
    max_cams = 4
    n = len(point_names)
    errors = np.full((max_cams, n), np.nan, dtype=np.float64)
    observed = np.zeros((max_cams, n), dtype=bool)
    reconstructed = np.zeros((max_cams, n), dtype=bool)
    weights = np.zeros((max_cams, n), dtype=np.float64)
    for idx, name in enumerate(point_names):
        err, views = per_point_error.get(name, (2.0, 4))
        errors[:views, idx] = err
        observed[:views, idx] = True
        reconstructed[:views, idx] = True
        weights[:views, idx] = 1.0
    diag = NamedReprojectionDiagnostics(
        source_ids=tuple(f"cam_{i}" for i in range(max_cams)),
        point_names=point_names,
        values=ReprojectionDiagnostics(
            errors=errors,
            observed=observed,
            reconstructed=reconstructed,
            weights=weights,
            units="pixels",
        ),
    )
    return (diag,)


def test_resolve_anchor_segment_name():
    assert resolve_anchor_segment_name(None) is None
    assert resolve_anchor_segment_name("weighted") is None
    assert resolve_anchor_segment_name("skull") == "skull"
    bundle = build_standard_human_bundle(detector_type="rtmpose", anchor_segment_name="weighted")
    assert bundle.anchor_segment_name is None


def test_reliability_weighted_anchor_resists_noisy_pelvis():
    weighted_bundle = build_standard_human_bundle(detector_type="rtmpose", anchor_segment_name="weighted")
    pelvis_bundle = replace(weighted_bundle, anchor_segment_name="pelvis")
    points = tracked_hands(weighted_bundle)
    seed_state = state_for(weighted_bundle)
    reconstruct_skeleton(bundle=weighted_bundle, state=seed_state, filtered_keypoints=points, compute_center_of_mass=False)
    fit = seed_state.scale_source.current_fit()

    noisy_points = {name: pt.copy() for name, pt in points.items()}
    for side in ("left", "right"):
        noisy_points[f"{side}_hip"] += np.array([120.0, -80.0, 90.0])

    # Clean head/upper body (1.5 px, 4 cams), noisy occluded hips (35 px, 2 cams).
    diagnostics = _make_diagnostics(
        weighted_bundle.tracker_keypoint_names,
        {"left_hip": (35.0, 2), "right_hip": (35.0, 2)},
    )
    weighted_clean = reconstruct_skeleton(
        bundle=weighted_bundle,
        state=state_for(weighted_bundle, fit),
        filtered_keypoints=points,
        compute_center_of_mass=False,
        reprojection_diagnostics=diagnostics,
    )
    weighted_noisy = reconstruct_skeleton(
        bundle=weighted_bundle,
        state=state_for(weighted_bundle, fit),
        filtered_keypoints=noisy_points,
        compute_center_of_mass=False,
        reprojection_diagnostics=diagnostics,
    )
    pelvis_clean = reconstruct_skeleton(
        bundle=pelvis_bundle,
        state=state_for(pelvis_bundle, fit),
        filtered_keypoints=points,
        compute_center_of_mass=False,
    )
    pelvis_noisy = reconstruct_skeleton(
        bundle=pelvis_bundle,
        state=state_for(pelvis_bundle, fit),
        filtered_keypoints=noisy_points,
        compute_center_of_mass=False,
    )
    weighted_pelvis_shift = float(np.linalg.norm(weighted_noisy.segment_origins["pelvis"] - weighted_clean.segment_origins["pelvis"]))
    pinned_pelvis_shift = float(np.linalg.norm(pelvis_noisy.segment_origins["pelvis"] - pelvis_clean.segment_origins["pelvis"]))
    weighted_thoracic_shift = float(np.linalg.norm(weighted_noisy.segment_origins["thoracic"] - weighted_clean.segment_origins["thoracic"]))
    pinned_thoracic_shift = float(np.linalg.norm(pelvis_noisy.segment_origins["thoracic"] - pelvis_clean.segment_origins["thoracic"]))
    assert weighted_pelvis_shift < pinned_pelvis_shift * 0.85
    assert weighted_thoracic_shift < pinned_thoracic_shift * 0.90


def test_length_residual_gate_drops_hallucinated_stretched_limb():
    bundle = build_standard_human_bundle(detector_type="rtmpose", anchor_segment_name="weighted")
    points = tracked_hands(bundle)
    seed_state = state_for(bundle)
    reconstruct_skeleton(bundle=bundle, state=seed_state, filtered_keypoints=points, compute_center_of_mass=False)
    fit = seed_state.scale_source.current_fit()

    corrupted = {name: pt.copy() for name, pt in points.items()}
    # Stretch left upper leg way beyond anatomical length (hallucinated under-desk knee).
    corrupted["left_knee"] = corrupted["left_hip"] + (corrupted["left_knee"] - corrupted["left_hip"]) * 2.5

    result = reconstruct_skeleton(
        bundle=bundle,
        state=state_for(bundle, fit),
        filtered_keypoints=corrupted,
        compute_center_of_mass=False,
    )
    assert "left_upper_leg" not in result.segment_origins
    assert "skull" in result.segment_origins


def test_adaptive_reprojection_gate_tightens_from_healthy_segments():
    gate = AdaptiveReprojectionGate()
    assert gate.effective_cutoff_px(ceiling_px=60.0) == 60.0

    names = ("nose", "left_shoulder", "right_shoulder", "left_elbow")
    diag = _make_diagnostics(names, {name: (2.0, 4) for name in names})

    # Unhealthy residuals must not feed the gate.
    unhealthy_res = np.array([150.0, 200.0])
    ref = np.array([300.0, 300.0])
    for _ in range(20):
        observe_healthy_frame_errors(
            gate=gate, residual=unhealthy_res, reference=ref, point_names=names, diagnostics=diag
        )
    assert gate.sample_count == 0
    assert gate.effective_cutoff_px(ceiling_px=60.0) == 60.0

    # Healthy frames warm up the gate and tighten the cutoff below 60 px.
    healthy_res = np.array([5.0, -4.0, 3.0])
    healthy_ref = np.array([300.0, 300.0, 300.0])
    for _ in range(ADAPTIVE_MIN_SAMPLES):
        observe_healthy_frame_errors(
            gate=gate, residual=healthy_res, reference=healthy_ref, point_names=names, diagnostics=diag
        )
    cutoff = gate.effective_cutoff_px(ceiling_px=60.0)
    assert 10.0 <= cutoff < 20.0
    assert gate.noise_scale_px == 4.0


def test_upper_body_torso_fallback_keeps_chest_and_clavicles_when_hips_missing():
    bundle = build_standard_human_bundle(detector_type="rtmpose", anchor_segment_name="weighted")
    points = tracked_hands(bundle)
    state = state_for(bundle)
    full = reconstruct_skeleton(
        bundle=bundle, state=state, filtered_keypoints=points, compute_center_of_mass=False, timestamp_s=1.0
    )
    assert "thoracic" in full.segment_origins
    scale_before = full.fitted_scale_mm

    # Drop both hips (seated behind desk) and advance past retention window.
    seated = {k: v for k, v in points.items() if "hip" not in k and "knee" not in k and "ankle" not in k}
    result = reconstruct_skeleton(
        bundle=bundle,
        state=state,
        filtered_keypoints=seated,
        compute_center_of_mass=False,
        timestamp_s=2.0,
        segment_retention_s=0.3,
    )
    assert "thoracic" in result.segment_origins
    assert "left_clavicle" in result.segment_origins
    assert "right_clavicle" in result.segment_origins
    assert "pelvis" not in result.segment_origins
    assert int(result.segment_status["thoracic"]) == 2
    assert result.generated_support is True
    assert result.fitted_scale_mm == scale_before


def test_quaternion_orientation_smoother_damps_jitter_and_resets_after_gap():
    from freemocap.core.skeletons.pose_smoothing import QuaternionPoseSmoother
    from skellyforge.core.skeleton.pose.pose_tensor import PoseTensor, SolutionCode

    smoother = QuaternionPoseSmoother(min_cutoff_hz=2.0, beta=0.0, gap_reset_s=0.3)

    def make_pose(angle_rad: float) -> PoseTensor:
        q = np.array([[np.cos(angle_rad / 2.0), 0.0, 0.0, np.sin(angle_rad / 2.0)]], dtype=np.float64)
        return PoseTensor(
            segment_names=("thoracic",),
            origins=np.zeros((1, 1, 3), dtype=np.float64),
            orientations=q[None, :, :],
            scale_estimates=np.ones((1, 1), dtype=np.float64),
            solution_codes=np.array([[int(SolutionCode.OBSERVATION_FRAME)]], dtype=np.uint8),
            hydration_status=np.array([[1]], dtype=np.uint8),
        )

    # First frame snaps.
    p0 = smoother.apply(poses=make_pose(0.0), timestamp_s=1.0, reliability_weights=np.array([1.0]))
    np.testing.assert_allclose(p0.orientations[0, 0], [1.0, 0.0, 0.0, 0.0], atol=1e-12)

    # Small step at 30 Hz is damped; lower reliability damps more strongly.
    low_rel = QuaternionPoseSmoother(min_cutoff_hz=2.0, beta=0.0, gap_reset_s=0.3)
    low_rel.apply(poses=make_pose(0.0), timestamp_s=1.0, reliability_weights=np.array([0.1]))
    p_hi = smoother.apply(poses=make_pose(0.2), timestamp_s=1.0 + 1 / 30.0, reliability_weights=np.array([1.0]))
    p_lo = low_rel.apply(poses=make_pose(0.2), timestamp_s=1.0 + 1 / 30.0, reliability_weights=np.array([0.1]))
    ang_hi = 2.0 * np.arccos(np.clip(abs(p_hi.orientations[0, 0, 0]), 0.0, 1.0))
    ang_lo = 2.0 * np.arccos(np.clip(abs(p_lo.orientations[0, 0, 0]), 0.0, 1.0))
    assert 0.0 < ang_lo < ang_hi < 0.2

    # After a gap > gap_reset_s, snaps cleanly to the new pose.
    p_gap = smoother.apply(poses=make_pose(0.5), timestamp_s=2.0, reliability_weights=np.array([1.0]))
    ang_gap = 2.0 * np.arccos(np.clip(abs(p_gap.orientations[0, 0, 0]), 0.0, 1.0))
    np.testing.assert_allclose(ang_gap, 0.5, atol=1e-9)
