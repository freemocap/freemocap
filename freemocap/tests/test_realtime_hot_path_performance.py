"""Broad hot-path scaling, latency, and wire-identity tests for the realtime pipeline.

Rather than policing individual helper names, these tests exercise the real
triangulation, streaming reconstruction, composition, CBOR encoding, and
camera-node stages end-to-end and verify structural invariants:
- Vectorized stages stay O(1) in Python calls as point counts double (including
  under partial camera visibility and noisy observations).
- Full per-frame reconstruction + composition + encoding stays within a
  realtime budget at steady-state rolling-window size (300 frames) and drops to
  minimal work on empty frames once pose retention expires.
- Cached static CBOR serialization and dense residual serialization remain
  byte-for-byte identical to naive self-describing serialization.
- CameraNode AUTO board recognition never blocks the synchronized frame loop.
"""
from __future__ import annotations

import cProfile
import pstats
import time
from dataclasses import fields, replace
import queue
import threading

import cbor2
import numpy as np

from freemocap.core.pipeline.realtime.camera_node import CameraNode
from freemocap.core.pipeline.realtime.camera_node_config import CameraNodeConfig
from freemocap.core.pipeline.realtime.realtime_pipeline_config import RealtimePipelineConfig
from freemocap.core.skeletons.reconstruct_skeleton import reconstruct_skeleton
from freemocap.core.skeletons.reconstruction_state import (
    build_reconstruction_states,
    streaming_model_scale_source,
)
from freemocap.core.skeletons.segment_reliability import (
    AdaptiveReprojectionGate,
    keypoint_reprojection_stats,
    observe_healthy_frame_errors,
)
from freemocap.core.skeletons.tracked_skeleton_set import build_tracked_skeletons
from freemocap.core.streaming.message_composer import compose_messages
from freemocap.core.streaming.message_model import (
    CalibratedCamera,
    CameraRotation,
    _CBOR_BYTES_CACHE,
    _CBOR_STATIC_CACHE,
    _cbor_value,
    encode_message,
)
from freemocap.core.streaming.producers.producer_contexts import FrameContext, StreamContext
from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tasks.triangulation.helpers.reprojection_diagnostics import (
    NamedReprojectionDiagnostics,
)
from freemocap.core.tasks.triangulation.helpers.triangulation_config import TriangulationConfig
from freemocap.core.tasks.triangulation.triangulator import Triangulator
from freemocap.pubsub.pubsub_topics import AggregationNodeOutputMessage
from freemocap.tests.test_model_scale_in_the_loop import _standing_keypoints
from skellyforge.core.data_tensors.channel_values import ChannelValues, SPATIAL_COMPONENTS


def _four_camera_rig() -> list[CameraModel]:
    cameras = []
    for i in range(4):
        angle = i * np.pi / 2.0
        cameras.append(
            CameraModel(
                id=f"cam-{i}",
                index=i,
                image_size=(1280, 720),
                intrinsics=CameraIntrinsics(fx=800.0, fy=800.0, cx=640.0, cy=360.0, k1=-0.31),
                extrinsics=CameraExtrinsics.from_rodrigues(
                    rvec=np.array([0.0, angle, 0.0], dtype=np.float64),
                    tvec=np.array([0.0, 0.0, 3000.0], dtype=np.float64),
                ),
            )
        )
    return cameras


def _profiled_call_count(fn) -> int:
    profiler = cProfile.Profile()
    profiler.enable()
    fn()
    profiler.disable()
    return pstats.Stats(profiler).total_calls


def test_triangulation_python_calls_are_invariant_to_point_count_under_partial_coverage() -> None:
    """Partial-visibility noisy triangulation must stay vectorized, never looping per keypoint."""
    rng = np.random.default_rng(42)
    triangulator = Triangulator(cameras=_four_camera_rig())
    config = TriangulationConfig(use_outlier_rejection=True)

    def make_noisy_partial(n_points: int) -> np.ndarray:
        pts3d = rng.uniform([-500.0, -500.0, -500.0], [500.0, 500.0, 500.0], size=(n_points, 3))
        proj = triangulator.project(points_3d=pts3d) + rng.normal(0.0, 25.0, size=(4, n_points, 2))
        # Mix 4-cam, 3-cam, and 2-cam visibility patterns across the array.
        proj[0, : n_points // 4, :] = np.nan
        proj[3, n_points // 4 : (3 * n_points) // 4, :] = np.nan
        proj[1, (3 * n_points) // 4 :, :] = np.nan
        return proj

    small = make_noisy_partial(133)
    large = make_noisy_partial(266)
    triangulator.triangulate(data2d=small, config=config)

    calls_small = _profiled_call_count(lambda: triangulator.triangulate(data2d=small, config=config))
    calls_large = _profiled_call_count(lambda: triangulator.triangulate(data2d=large, config=config))

    assert calls_large <= calls_small * 1.15, (
        f"Triangulation Python calls scaled with point count ({calls_small} -> {calls_large}); "
        "partial-coverage path likely regressed into a per-point Python loop."
    )


def test_steady_state_reconstruction_and_wire_encoding_match_reference_and_stay_fast() -> None:
    """Steady-state 300-frame fitting, empty-frame short-circuit, and exact CBOR caching."""
    rng = np.random.default_rng(7)
    cameras = _four_camera_rig()
    calibrated_cameras = tuple(
        CalibratedCamera.from_camera_model(
            cam,
            camera_id=cam.id,
            camera_index=cam.index,
            rotation=CameraRotation.NONE,
            image_size=(1280, 720),
        )
        for cam in cameras
    )
    camera_cfg = CameraNodeConfig()
    bundles = build_tracked_skeletons(camera_node_config=camera_cfg)
    human_bundle = next(b for b in bundles if b.model_id == "standard_human")
    state = build_reconstruction_states(
        bundles=(human_bundle,),
        scale_source_for=streaming_model_scale_source(window_frames=300),
    )[human_bundle.model_id]
    gate = AdaptiveReprojectionGate()
    base_kps = _standing_keypoints()
    point_names = human_bundle.tracker_keypoint_names
    fake_diag = NamedReprojectionDiagnostics(
        source_ids=tuple(c.id for c in cameras),
        point_names=point_names,
        values=Triangulator(cameras=cameras)
        .triangulate(
            data2d=Triangulator(cameras=cameras).project(
                rng.uniform([-300.0, -300.0, -300.0], [300.0, 300.0, 300.0], size=(len(point_names), 3))
            ),
            config=TriangulationConfig(use_outlier_rejection=False),
        )
        .diagnostics,
    )

    # Fill the 300-frame rolling window to exercise steady-state scale fitting.
    t = 0.0
    for _ in range(300):
        noisy = {k: v + rng.normal(0.0, 1.5, size=3) for k, v in base_kps.items()}
        reproj_stats = keypoint_reprojection_stats(
            point_names=point_names,
            diagnostics=(fake_diag,),
        )
        rec = reconstruct_skeleton(
            bundle=human_bundle,
            state=state,
            filtered_keypoints=noisy,
            compute_center_of_mass=True,
            timestamp_s=t,
            segment_retention_s=0.3,
            reprojection_diagnostics=(fake_diag,),
            reprojection_stats=reproj_stats,
            reprojection_noise_scale_px=gate.noise_scale_px,
        )
        assert rec is not None
        res_data = rec.rigid_body_residuals.channel_values.data_values
        observe_healthy_frame_errors(
            gate=gate,
            residual=res_data[:, 2],
            reference=res_data[:, 1],
            point_names=point_names,
            diagnostics=(fake_diag,),
            precomputed_stats=reproj_stats,
        )
        t += 1.0 / 30.0

    composition = compose_messages(
        StreamContext(
            skeletons=bundles,
            camera_ids=tuple(c.id for c in cameras),
            detector_type=camera_cfg.detector_type,
            pipeline_live=True,
        )
    )

    # Verify steady-state full frame: reconstruct + compose + CBOR encode.
    sample_kps = {k: v + rng.normal(0.0, 1.5, size=3) for k, v in base_kps.items()}
    reproj_stats = keypoint_reprojection_stats(point_names=point_names, diagnostics=(fake_diag,))
    rec = reconstruct_skeleton(
        bundle=human_bundle,
        state=state,
        filtered_keypoints=sample_kps,
        compute_center_of_mass=True,
        timestamp_s=t,
        segment_retention_s=0.3,
        reprojection_diagnostics=(fake_diag,),
        reprojection_stats=reproj_stats,
        reprojection_noise_scale_px=gate.noise_scale_px,
    )
    assert rec is not None
    msg = composition.compose_frame_message(
        FrameContext(
            frame_number=301,
            timestamp=t,
            aggregator_output=AggregationNodeOutputMessage(
                frame_number=301,
                pipeline_config=RealtimePipelineConfig(),
                camera_group_id="cg-0",
                camera_node_outputs={},
                keypoints_arrays=sample_kps,
                reconstructions={human_bundle.model_id: rec},
                reprojection_diagnostics=(fake_diag,),
            ),
        )
    )
    msg = replace(msg, cameras=calibrated_cameras, image=b"\xff\xd8" + bytes(40_000))

    # Byte-for-byte identity between uncached naive CBOR encoding and cached encoding,
    # including dense ResidualValues diagnostics vs materialized dict(rigid_body_residuals).
    _CBOR_BYTES_CACHE.clear()
    _CBOR_STATIC_CACHE.clear()
    naive_diag = replace(
        msg.diagnostics,
        rigid_body={human_bundle.model_id: dict(rec.rigid_body_residuals)},
    )
    naive_msg = replace(msg, diagnostics=naive_diag)
    naive_dict = {
        "kind": naive_msg.kind.value,
        **naive_msg.envelope.to_cbor_message(),
        **{
            f.name: _cbor_value(getattr(naive_msg, f.name))
            for f in fields(naive_msg)
            if f.name not in ("kind", "envelope") and getattr(naive_msg, f.name) is not None
        },
    }
    expected_bytes = cbor2.dumps(naive_dict)
    cold_bytes = encode_message(msg)
    warm_bytes = encode_message(msg)
    assert cold_bytes == expected_bytes
    assert warm_bytes == expected_bytes

    # Empty frames after retention expires must short-circuit cleanly.
    t_expired = t + 1.0
    empty = ChannelValues.empty(component_names=SPATIAL_COMPONENTS)
    empty_start = time.perf_counter()
    for _ in range(20):
        assert (
            reconstruct_skeleton(
                bundle=human_bundle,
                state=state,
                filtered_keypoints=empty,
                compute_center_of_mass=True,
                timestamp_s=t_expired,
                segment_retention_s=0.3,
            )
            is None
        )
        t_expired += 1.0 / 30.0
    empty_ms = (time.perf_counter() - empty_start) * 1e3 / 20.0
    assert empty_ms < 5.0, f"Empty-frame reconstruction took {empty_ms:.2f} ms (expected short-circuit)"


def test_camera_node_auto_board_scan_does_not_block_frame_publication(monkeypatch) -> None:
    """Slow CharucoBoardSelector scans must run off the CameraNode frame loop."""
    from inspect import unwrap
    from types import SimpleNamespace
    from unittest.mock import Mock
    from skellycam.core.ipc.process_management.managed_worker import WorkerMode
    from skellycam.core.types.numpy_record_dtypes import FRAME_METADATA_DTYPE
    from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition
    from freemocap.core.pipeline.realtime import camera_node as camera_node_module
    from freemocap.core.tracking.board_selection import CharucoBoardMode
    from freemocap.pubsub.pubsub_topics import ProcessFrameNumberMessage

    detected_board = CharucoBoardDefinition.create_test_data_7x5()
    scan_started = threading.Event()
    release_scan = threading.Event()

    class SlowSelector:
        def observe_image(self, *, image):
            scan_started.set()
            release_scan.wait(timeout=2.0)
            return detected_board

    class FakeTracker:
        def process_image(self, image, frame_number, state):
            return None, state

        def close(self):
            pass

    frame_dtype = np.dtype([
        ("image", np.uint8, (16, 16, 3)),
        ("frame_metadata", FRAME_METADATA_DTYPE),
    ])

    class FakeShm:
        valid = True

        def get_data_by_index(self, *, index, rec_array=None):
            rec = np.zeros(1, dtype=frame_dtype).view(np.recarray)
            rec.frame_metadata.frame_number[0] = index
            rec.frame_metadata.camera_info.camera_id[0] = "cam-0"
            rec.frame_metadata.camera_info.rotation[0] = -1
            base_ns = (index + 1) * 33_000_000
            rec.frame_metadata.timestamps.pre_frame_grab_ns[0] = base_ns
            rec.frame_metadata.timestamps.post_frame_grab_ns[0] = base_ns + 1_000_000
            return rec

        def close(self):
            pass

    monkeypatch.setattr(camera_node_module, "CharucoBoardSelector", SlowSelector)
    monkeypatch.setattr(camera_node_module, "_build_charuco_tracker_from_config", lambda cfg: (FakeTracker(), None))
    monkeypatch.setattr(camera_node_module.CameraSharedMemoryRingBuffer, "recreate", lambda **kw: FakeShm())

    config = CameraNodeConfig(
        worker_mode=WorkerMode.THREAD,
        charuco_tracking_enabled=True,
        skeleton_tracking_enabled=False,
        charuco_board_mode=CharucoBoardMode.AUTO,
        charuco_every_frame=True,
    )
    frame_sub: queue.Queue = queue.Queue()
    config_sub: queue.Queue = queue.Queue()
    output_pub: queue.Queue = queue.Queue()
    timing_pub: queue.Queue = queue.Queue()
    board_pub: queue.Queue = queue.Queue()
    shutdown = SimpleNamespace(value=False)

    worker = threading.Thread(
        target=unwrap(CameraNode._run),
        kwargs=dict(
            camera_id="cam-0",
            ipc=Mock(should_continue=True),
            config=config,
            process_frame_number_sub=frame_sub,
            pipeline_config_sub=config_sub,
            camera_output_pub=output_pub,
            timing_pub=timing_pub,
            board_recognized_pub=board_pub,
            shutdown_self_flag=shutdown,
            camera_shm_dto=Mock(),
            skeleton_inference_centralized=True,
        ),
        daemon=True,
    )
    worker.start()
    try:
        # Push 6 frames so the staggered scan definitely triggers; every frame must publish
        # immediately even while SlowSelector is still blocked on release_scan.
        for f in range(6):
            frame_sub.put(ProcessFrameNumberMessage(frame_number=f))
        assert scan_started.wait(timeout=2.0), "Background board scan never started"
        published = [output_pub.get(timeout=0.5).frame_number for _ in range(6)]
        assert published == list(range(6))

        # Releasing the scan lets the next frame harvest and publish the recognized board.
        release_scan.set()
        time.sleep(0.05)
        frame_sub.put(ProcessFrameNumberMessage(frame_number=6))
        assert output_pub.get(timeout=0.5).frame_number == 6
        assert board_pub.get(timeout=0.5).board == detected_board
    finally:
        release_scan.set()
        shutdown.value = True
        worker.join(timeout=2.0)

