"""CalibrationStateTracker: wraps calibration with validity tracking.

Uses Triangulator (pure CameraModel-based DLT) instead of AniposeCameraGroup.
Provides optimistic loading, graceful degradation on repeated triangulation
failure, and periodic file-change detection for hot-reloading.
"""

import logging
import os
import time
from collections.abc import Mapping
from pathlib import Path
from freemocap.core.reconstruction.reference_transform import ReferenceTransform
from freemocap.core.reconstruction.coordinate_conventions import RECONSTRUCTION_TO_CALIBRATION
from skellyforge.core.math.geometry.transform_math import Transform

from freemocap.core.pipeline.pipeline_stage_timer import PipelineStageTimer

import numpy as np
from skellyforge.core.data_tensors.channel_values import ChannelValues, SPATIAL_COMPONENTS
from numpy.typing import NDArray
from skellycam.core.types.type_overloads import CameraIdString, CameraIndexInt
from skellytracker.core.data_primitives.observation import Observation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition
from freemocap.core.tracking.observation_arrays import observation_arrays, aligned_coordinates

from freemocap.core.tasks.calibration.shared.board_on_ground import BoardOnGround, ground_plane_of
from freemocap.core.tasks.calibration.shared.calibration_result import CalibrationResult
from freemocap.core.tasks.calibration.shared import calibration_paths
from freemocap.core.tasks.calibration.shared.calibration_transform import (
    CalibrationTransform, CalibrationTransformType,
)
from freemocap.core.tasks.calibration.shared.calibration_update import CalibrationUpdateRequest
from freemocap.core.tasks.calibration.shared.groundplane_math import CharucoGeometryError
from freemocap.core.tasks.calibration.shared.loaded_calibration import LoadedCalibration
from freemocap.core.tasks.calibration.camera_matching.matching_models import CameraMatchingResult, CameraMatchingStatus, MatchingFailurePolicy
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tasks.calibration.shared.calibration_camera_binding import (
    CalibrationBinding,
    CalibrationMatchKind,
    bind_calibration_to_live_cameras,
)
from freemocap.core.tasks.triangulation.helpers.angulation_result import AngulationResult
from freemocap.core.tasks.triangulation.helpers.reprojection_diagnostics import NamedReprojectionDiagnostics
from freemocap.core.tasks.triangulation.helpers.project_single_camera import project_2d_observation_to_3d
from freemocap.core.tasks.triangulation.helpers.triangulation_config import TriangulationConfig
from freemocap.core.tasks.triangulation.triangulator import Triangulator

logger = logging.getLogger(__name__)

# Invalidate calibration after this many consecutive triangulation failures
MAX_CONSECUTIVE_FAILURES: int = 10


def _same_camera_assignment(first: CalibrationBinding | None, second: CalibrationBinding | None) -> bool:
    """Compare selected calibration-owned models without ndarray-valued equality."""
    if first is None or second is None:
        return first is second
    return first.by_live_id.keys() == second.by_live_id.keys() and all(
        camera is second.by_live_id[source] for source, camera in first.by_live_id.items())


def _strip_stage_prefix(name: str) -> str:
    """Strip the stage prefix that Observation.to_keypoints() adds.

    "body.nose" → "nose", "charuco.CharucoCorner-0" → "CharucoCorner-0".
    Names without a dot are returned unchanged.
    """
    dot = name.find(".")
    return name[dot + 1:] if dot != -1 else name


class CalibrationStateTracker:
    """Tracks whether we have a valid calibration and provides safe triangulation.

    Uses the pure Triangulator (DLT from CameraModel) rather than AniposeCameraGroup.

    Lifecycle:
      1. On creation, load the selected calibration, or the latest successful
         calibration when no explicit path is supplied.
      2. Triangulation requests go through try_triangulate(), which returns
         None if no valid calibration is loaded.
      3. If triangulation fails repeatedly (MAX_CONSECUTIVE_FAILURES), the
         calibration is invalidated. A single bad frame does not kill 3D.
      4. check_for_update() polls the calibration file mtime and reloads
         if the file has changed. Unreadable calibration invalidates geometry
         and raises an error, unless the calibration is not required.
    """

    def __init__(self) -> None:
        self._source_calibration: CalibrationResult | None = None
        self._reference_transform: ReferenceTransform | None = None
        self._calibration: CalibrationResult | None = None
        self._triangulator: Triangulator | None = None
        self._is_valid: bool = False
        self._consecutive_failure_count: int = 0
        self._calibration_path: Path | None = None
        self._calibration_file_mtime: float | None = None
        # None selects the canonical latest successful calibration.
        self._configured_path: Path | None = None
        # Maps frozenset of active calibration-name strings -> pre-built sub-Triangulator.
        # Lazily populated on first frame with a given camera subset; reused thereafter.
        self._subset_triangulator_cache: dict[frozenset, Triangulator] = {}
        # Which calibration camera describes which live camera, and whether the
        # calibration applies to this camera set at all. Recomputed only when the
        # calibration or the live camera set changes -- never per frame.
        self._binding: CalibrationBinding | None = None
        self._binding_key: tuple | None = None
        # The key we have already spoken about, so a persistent mismatch is reported
        # exactly once rather than on every frame.
        self._binding_reported_key: tuple | None = None
        # Bumped on every successful load. Part of the binding key so that reloading a
        # DIFFERENT calibration with the same camera set still re-evaluates.
        self._calibration_generation: int = 0
        # Set while a calibration is being recorded: cameras come from `install_estimate`, not from the file.
        self._estimating: bool = False
        self.is_required: bool = True

        # self._timer = PipelineStageTimer(name="CalibrationStateTracker")

    @classmethod
    def create_and_try_load(
        cls, calibration_toml_path: Path | None = None, *, is_required: bool = True,
    ) -> "CalibrationStateTracker":
        """Create a tracker and optimistically try to load a calibration.

        Args:
            calibration_toml_path: Explicit calibration TOML to load from.
                If None, use and watch the latest successful calibration.
            is_required: Whether a calibration that cannot be read is an error.
        """
        tracker = cls()
        tracker.is_required = is_required
        tracker._configured_path = calibration_toml_path
        tracker._try_load_latest()
        return tracker

    def set_reference_transform(self, *, reference_transform: ReferenceTransform | None) -> bool:
        """Replace the absolute offset from source geometry, without accumulating edits."""
        if reference_transform == self._reference_transform:
            return False
        self._reference_transform = reference_transform
        if self._source_calibration is None:
            return False
        calibration = self._transform_source(calibration=self._source_calibration)
        triangulator = Triangulator(cameras=calibration.cameras)
        self._calibration = calibration
        self._triangulator = triangulator
        self._calibration_generation += 1
        self._subset_triangulator_cache.clear()
        self._binding = None
        self._binding_key = None
        return True

    def _transform_source(self, *, calibration: CalibrationResult) -> CalibrationResult:
        if self._reference_transform is None:
            return calibration
        offset = self._reference_transform.to_transform()
        transform = Transform(
            rotation=RECONSTRUCTION_TO_CALIBRATION.convert_quaternion(quaternion=offset.rotation),
            translation=RECONSTRUCTION_TO_CALIBRATION.convert_displacement(displacement=offset.translation),
        )
        return calibration.model_copy(update={
            "cameras": [camera.in_world_frame(transform=transform) for camera in calibration.cameras],
        })

    def set_source_path(self, calibration_toml_path: Path | None) -> bool:
        """Re-point the tracker at a different calibration source (live update).

        If the configured path changed, reloads immediately from the new
        source. None returns to the latest successful calibration.

        Returns:
            True if the calibration source changed.
        """
        if calibration_toml_path == self._configured_path:
            return False
        logger.info(
            f"Calibration source path changed: {self._configured_path} -> {calibration_toml_path}"
        )
        self._configured_path = calibration_toml_path
        if self._estimating:
            return False  # `end_estimate` loads it
        self._invalidate()
        self._try_load_latest()
        return True

    @property
    def is_valid(self) -> bool:
        return self._is_valid and self._triangulator is not None

    @property
    def binding(self) -> CalibrationBinding | None:
        """How the live cameras map onto the calibration, or None before `bind_live_cameras`."""
        return self._binding

    @property
    def generation(self) -> int:
        return self._calibration_generation

    def reset_matching(self, *, camera_indices: Mapping[str, int]) -> bool:
        previous_binding, was_applicable = self._binding, self.is_applicable()
        self._binding_key = None
        self.bind_live_cameras(live_camera_indices=camera_indices)
        return (not _same_camera_assignment(previous_binding, self._binding)
                or was_applicable != self.is_applicable())

    def apply_matching(self, *, source_ids: tuple[str, ...], result: CameraMatchingResult, failure_policy: MatchingFailurePolicy) -> bool:
        """Install accepted metadata and report changes that invalidate reconstruction history."""
        if self._calibration is None:
            raise ValueError("Cannot install camera matching without calibration")
        if result.status is CameraMatchingStatus.INSUFFICIENT:
            return False
        accepted = result.status in (CameraMatchingStatus.INITIAL_ACCEPTED, CameraMatchingStatus.MATCHED)
        if not accepted:
            if failure_policy is MatchingFailurePolicy.STOP:
                raise ValueError(f"Camera matching stopped by configured failure policy: {result.status}")
            logger.info(f"Camera geometry matching: {result.status}; retaining the current camera binding (continue policy)")
            return False
        if result.assignment is None:
            raise ValueError("Accepted camera matching requires an assignment")
        previous_binding, was_applicable = self._binding, self.is_applicable()
        self._binding = CalibrationBinding(
            by_live_id={source: self._calibration.cameras[result.assignment[index]]
                        for index, source in enumerate(source_ids)},
            kind=CalibrationMatchKind.GEOMETRY,
            applicable=True, reason=f"Camera geometry matching: {result.status}",
            live_camera_ids=source_ids, calibration_camera_ids=tuple(camera.id for camera in self._calibration.cameras),
        )
        assignment_changed = not _same_camera_assignment(previous_binding, self._binding)
        if assignment_changed:
            self._subset_triangulator_cache.clear()
        logger.info(self._binding.reason)
        self._is_valid = True
        self._consecutive_failure_count = 0
        return assignment_changed or was_applicable != self.is_applicable()

    def begin_estimate(self) -> None:
        """Put the loaded calibration aside: the cameras being calibrated may have been moved since it was made."""
        self._invalidate()
        self._estimating = True

    def install_estimate(self, *, cameras: tuple[CameraModel, ...], live_camera_ids: tuple[CameraIdString, ...]) -> None:
        """Triangulate with the cameras placed so far. The others stay unbound until they have a place too."""
        self._triangulator = Triangulator(cameras=list(cameras))
        self._subset_triangulator_cache.clear()
        by_id = {camera.id: camera for camera in cameras}
        self._binding = CalibrationBinding(
            by_live_id={camera_id: by_id.get(camera_id) for camera_id in live_camera_ids},
            kind=CalibrationMatchKind.ESTIMATED, applicable=True,
            reason="Estimated from the calibration that is being recorded.",
            live_camera_ids=live_camera_ids, calibration_camera_ids=tuple(by_id),
        )
        self._is_valid = True
        self._consecutive_failure_count = 0

    def end_estimate(self) -> None:
        self._estimating = False
        self._invalidate()
        self._try_load_latest()

    def is_applicable(self) -> bool:
        """Whether the loaded calibration actually describes the current camera set.

        Distinct from `is_valid`: a calibration can be perfectly well-formed and simply
        not describe the cameras that are plugged in right now. That is an expected
        condition, not a failure, and it must never discard the calibration.
        """
        return self.is_valid and self._binding is not None and self._binding.applicable

    def bind_live_cameras(
        self,
        *,
        live_camera_indices: Mapping[CameraIdString, CameraIndexInt],
    ) -> CalibrationBinding | None:
        """Resolve the live camera set against the loaded calibration.

        Cheap to call often: the answer is memoized on (calibration generation, live
        camera id+index set) and only recomputed when one of those changes. The result
        is reported exactly ONCE per key -- a calibration that does not fit the current
        cameras is normal, so it gets one WARNING and then silence, not a line per frame.

        Returns None when there is no calibration loaded at all.
        """
        if self._calibration is None:
            return None

        key = (
            self._calibration_generation,
            frozenset(live_camera_indices.items()),
        )
        if key == self._binding_key and self._binding is not None:
            return self._binding

        binding = bind_calibration_to_live_cameras(
            calibration_cameras=self._calibration.cameras,
            live_camera_indices=live_camera_indices,
        )
        self._binding = binding
        self._binding_key = key
        # A different binding means a different set of active cameras for the triangulator.
        self._subset_triangulator_cache.clear()

        if self._binding_reported_key != key:
            self._binding_reported_key = key
            if binding.kind is CalibrationMatchKind.EXACT:
                logger.info(f"Calibration applies to the live cameras. {binding.reason}")
            elif binding.kind is CalibrationMatchKind.INDEX:
                logger.warning(f"Calibration matched by index, not id. {binding.reason}")
            else:
                # Not an error. Cameras get replugged; the calibration on hand often
                # will not fit. Say it once, then run 2D-only until something changes.
                logger.warning(
                    f"Loaded calibration does not describe the connected cameras -- "
                    f"skipping triangulation (2D only) until the calibration or the "
                    f"camera set changes. {binding.reason}"
                )
        return binding

    @property
    def triangulator(self) -> Triangulator:
        """The loaded triangulator — raises when there is no valid calibration.

        Callers gate on ``is_valid`` first; this property fails loud rather
        than returning None for an unchecked caller.
        """
        if self._triangulator is None:
            raise ValueError("No valid calibration — triangulator is not available")
        return self._triangulator

    @property
    def calibration_path(self) -> Path | None:
        return self._calibration_path

    @property
    def calibration(self) -> CalibrationResult | None:
        """The loaded calibration, or None when there is no valid calibration."""
        return self._calibration

    def commit_reference_transform(self, *, request: CalibrationUpdateRequest) -> LoadedCalibration:
        """Bake the active offset into the selected file, then consume that offset.

        Called by the owning worker between frames. Nothing in runtime state is
        changed until replacement geometry is prepared and the file save succeeds.
        """
        if (
            self._resolve_source_path().expanduser().resolve()
            != request.path.expanduser().resolve()
        ):
            raise ValueError("The selected calibration changed before saving.")
        if self._reference_transform is None:
            raise ValueError("There is no active runtime transform to save.")
        expected = CalibrationTransform.from_transform(
            operation=CalibrationTransformType.MANUAL,
            transform=self._reference_transform.to_transform(),
        )
        if len(request.transformations) != 1:
            raise ValueError("Save the single active runtime transform.")
        requested = request.transformations[0]
        if (
            requested.operation != expected.operation
            or not requested.to_transform().rotation.is_same_rotation(
                other=expected.to_transform().rotation,
            )
            or not np.allclose(
                requested.translation_mm, expected.translation_mm,
                rtol=0, atol=1e-9,
            )
        ):
            raise ValueError("The runtime transform changed before saving.")
        # Persist the worker's exact preview, after checking the client's intent.
        request = CalibrationUpdateRequest(
            path=request.path,
            expected_mtime_ms=request.expected_mtime_ms,
            transformations=(expected,),
            recording_id=request.recording_id,
        )
        return self._save_transformed(request=request)

    def stand_on(self, *, board_on_ground: BoardOnGround, board: CharucoBoardDefinition) -> LoadedCalibration:
        """Make the place of the board the ground plane of the calibration in use, in its file too.

        A manual offset ends with it: it was meant for the ground plane from before.
        """
        if not self.is_applicable():
            raise ValueError("No calibration of these cameras is in use.")
        saved = {camera.id: camera for camera in self._source_calibration.cameras}
        cameras = {live_id: saved[camera.id] for live_id, camera in self._binding.by_live_id.items()
                   if camera is not None and live_id in board_on_ground.corners_px}
        if len(cameras) < 2:
            raise ValueError("Fewer than two cameras of the calibration in use see the board.")
        try:
            ground = ground_plane_of(
                cameras=tuple(cameras.values()), corners_px=board_on_ground.pixels(camera_ids=tuple(cameras)), board=board)
        except CharucoGeometryError as error:
            raise ValueError(f"The calibration in use does not fit the board. {error}") from error
        return self._save_transformed(request=CalibrationUpdateRequest(
            path=self._calibration_path,
            expected_mtime_ms=self._calibration_path.stat().st_mtime_ns / 1_000_000,
            transformations=(CalibrationTransform.from_ground_plane(result=ground),),
        ))

    def _save_transformed(self, *, request: CalibrationUpdateRequest) -> LoadedCalibration:
        with request.prepare() as prepared:
            triangulator = Triangulator(cameras=prepared.calibration.cameras)
            response = prepared.commit()
            self._reference_transform = None
            self._source_calibration = prepared.calibration
            self._calibration = prepared.calibration
            self._triangulator = triangulator
            self._calibration_path = response.path
            self._calibration_file_mtime = response.path.stat().st_mtime
            self._is_valid = True
            self._consecutive_failure_count = 0
            self._calibration_generation += 1
            self._subset_triangulator_cache.clear()
            self._binding = None
            self._binding_key = None
            return response

    def check_for_update(self) -> bool:
        """Watch the selected/default file, including the first calibration save."""
        if self._estimating:
            return False
        path = self._resolve_source_path()
        try:
            mtime = path.stat().st_mtime
        except FileNotFoundError:
            if self._configured_path is not None and self.is_required:
                self._invalidate()
                raise
            if self.is_valid:
                self._invalidate()
            self._calibration_file_mtime = None
            return False
        except OSError:
            self._invalidate()
            raise
        if mtime == self._calibration_file_mtime:
            return False
        return self._try_load_from_path(path=path)

    def _try_load_latest(self) -> bool:
        """Load the explicit selection or the canonical latest calibration."""
        path = self._resolve_source_path()
        if self._configured_path is None and not path.exists():
            logger.warning(f"No calibration found at {path}; waiting for a successful calibration save.")
            return False
        return self._try_load_from_path(path=path)

    def _resolve_source_path(self) -> Path:
        return self._configured_path or calibration_paths.get_last_successful_calibration_toml_path()

    def _try_load_from_path(self, path: Path) -> bool:
        """Attempt to load calibration from an anipose-format TOML file.

        On success, replaces the current calibration state.
        On failure, invalidates calibration and propagates the error if the calibration is required.

        Returns:
            True if calibration was loaded successfully.
        """
        try:
            source_calibration = CalibrationResult.load_toml(path)
            calibration = self._transform_source(calibration=source_calibration)
            cameras = calibration.cameras
            triangulator = Triangulator(cameras=cameras)

            # Only swap state after everything succeeded
            self._triangulator = triangulator
            self._source_calibration = source_calibration
            self._calibration = calibration
            self._calibration_path = path
            self._is_valid = True
            self._consecutive_failure_count = 0
            self._calibration_file_mtime = os.path.getmtime(path)
            logger.info(
                f"Loaded calibration from {path} with "
                f"{len(cameras)} cameras: {[c.id for c in cameras]}"
            )
            self._calibration_generation += 1
            self._subset_triangulator_cache.clear()
            self._binding = None
            self._binding_key = None

            return True
        except Exception:
            self._invalidate()
            if self.is_required:
                raise
            logger.exception(f"Cannot read the calibration {path}; going on without it")
            self._calibration_file_mtime = path.stat().st_mtime if path.exists() else None
            return False

    def try_angulate(
        self,
        *,
        frame_number: int,
        frame_observations_by_camera: dict[CameraIdString, Observation],
        max_reprojection_error_px: float,
        triangulation_config: TriangulationConfig | None = None,
    ) -> AngulationResult | None:
        """Attempt triangulation with reprojection error gating.

        Uses shared observation arrays to align named image coordinates from each camera,
        finds points visible in ≥2 cameras, triangulates via DLT, and rejects
        points whose mean reprojection error exceeds max_reprojection_error_px.

        Returns an ``AngulationResult`` — triangulated 3D points plus their
        per-point mean reprojection errors (None on the single-camera planar
        path, where reprojection error is undefined) — or None if no valid
        calibration is loaded or triangulation failed.
        """
        # A metric reference offset cannot be applied to pixel-space planar output.
        if self._reference_transform is not None and len(frame_observations_by_camera) < 2:
            return None
        if not self.is_valid:
            # Single-camera: projection doesn't need calibration
            if len(frame_observations_by_camera) == 1:
                obs = next(iter(frame_observations_by_camera.values()))
                self._consecutive_failure_count = 0
                return AngulationResult(
                    points=project_2d_observation_to_3d(observation=obs),
                    errors_px=None, diagnostics=None,
                )
            return None

        # Identity is settled before we get here, by `bind_live_cameras`. A calibration
        # that does not describe these cameras is an expected condition, already reported
        # once -- it is not a triangulation failure and must not touch the failure counter.
        if not self.is_applicable():
            return None

        if triangulation_config is None:
            triangulation_config = TriangulationConfig()

        try:
            binding = self._binding
            assert binding is not None  # guaranteed by is_applicable()

            # Map live cam_id -> calibration camera. The Triangulator is built from
            # calibration CameraModels, so its keys are calibration ids.
            matched_obs_by_cam: dict[str, Observation] = {}
            for cam_id, obs in frame_observations_by_camera.items():
                camera_model = binding.by_live_id.get(cam_id)
                if camera_model is None:
                    # A camera the binding does not cover (it appeared after the last
                    # bind). Skip its observation; the next bind will pick it up.
                    continue
                matched_obs_by_cam[camera_model.id] = obs

            if len(matched_obs_by_cam) == 0:
                return AngulationResult(points=ChannelValues.empty(component_names=SPATIAL_COMPONENTS), errors_px=ChannelValues.empty(component_names=()), diagnostics=None)
            if len(matched_obs_by_cam) == 1:
                if self._reference_transform is not None:
                    return None
                obs = next(iter(matched_obs_by_cam.values()))
                result = project_2d_observation_to_3d(observation=obs)
                self._consecutive_failure_count = 0
                return AngulationResult(points=result, errors_px=None, diagnostics=None)

            # Reuse a cached sub-triangulator for this camera subset; only build
            # a new one when we see a novel active-camera combination.
            active_cam_set: frozenset[str] = frozenset(matched_obs_by_cam.keys())
            if active_cam_set == frozenset(self._triangulator.camera_ids):
                sub_triangulator = self._triangulator
            elif active_cam_set in self._subset_triangulator_cache:
                sub_triangulator = self._subset_triangulator_cache[active_cam_set]
            else:
                sub_triangulator = Triangulator(
                    cameras=[
                        cam for cam in self._triangulator.cameras
                        if cam.id in matched_obs_by_cam
                    ]
                )
                self._subset_triangulator_cache[active_cam_set] = sub_triangulator
            ordered_cam_names: list[str] = sub_triangulator.camera_ids
            n_cameras = len(ordered_cam_names)

            # Align all observed names across cameras; the solver reports unavailable
            # reconstructions when too few cameras observed a point.
            ordered_obs: list[Observation] = [
                matched_obs_by_cam[c] for c in ordered_cam_names
            ]
            keypoints = [observation_arrays(observation) for observation in ordered_obs]
            point_names_seq = tuple(dict.fromkeys(name for points in keypoints for name in points.point_names))
            stacked = np.stack([aligned_coordinates(points, point_names=point_names_seq, image_only=True)
                                for points in keypoints])
            # Triangulate the single frame
            _t0 = time.perf_counter()
            triangulation_result = sub_triangulator.triangulate(
                data2d=stacked,
                config=triangulation_config,
            )
            points_3d = triangulation_result.points_3d  # (n_points, 3)
#             self._timer.record("triangulate", (time.perf_counter() - _t0) * 1e3)

            # Reprojection error gate (in pixels, mean across valid cameras)
            _t0 = time.perf_counter()
            errors = triangulation_result.reprojection_error
            counts = np.isfinite(errors).sum(axis=0)
            mean_reproj_error = np.divide(np.nansum(errors, axis=0), counts,
                                         out=np.full(errors.shape[1:], np.nan), where=counts > 0)
            bad_mask = mean_reproj_error > max_reprojection_error_px
            if np.any(bad_mask):
                n_bad = int(np.sum(bad_mask))
                n_total = len(point_names_seq)
                points_3d[bad_mask] = np.nan
#             self._timer.record("mean_reproj_error", (time.perf_counter() - _t0) * 1e3)

            # Build result, excluding NaN points. Strip the stage prefix that
            # to_keypoints() adds (e.g. "body.nose" → "nose") so downstream code
            # sees the canonical unprefixed names. Each surviving point keeps
            # its mean reprojection error alongside its position.
            _t0 = time.perf_counter()
            valid_pt_mask = ~np.isnan(points_3d).any(axis=1)
            names = tuple(_strip_stage_prefix(name) for name in point_names_seq)
            points = ChannelValues(names, points_3d, valid_pt_mask, component_names=SPATIAL_COMPONENTS)
            errors_px = ChannelValues(names, mean_reproj_error, valid_pt_mask, component_names=())

            # Triangulation succeeded — reset failure counter
            self._consecutive_failure_count = 0
            return AngulationResult(points=points, errors_px=errors_px, diagnostics=NamedReprojectionDiagnostics(
                source_ids=tuple(binding.live_id_for_calibration_id[name] for name in ordered_cam_names),
                point_names=point_names_seq, values=triangulation_result.diagnostics,
            ))

        except (ValueError, IndexError, np.linalg.LinAlgError) as e:
            # NUMERICAL failure only. Camera-identity mismatch is settled up front by
            # `bind_live_cameras` and can no longer reach this counter; anything else
            # (a TypeError, an AttributeError) is a programming error and must escape.
            self._consecutive_failure_count += 1
            if self._consecutive_failure_count >= MAX_CONSECUTIVE_FAILURES:
                logger.error(
                    f"Triangulation failed numerically {self._consecutive_failure_count} times "
                    f"consecutively — invalidating calibration. Last error: {e}"
                )
                self._invalidate()
            else:
                logger.debug(
                    f"Triangulation failed (failure "
                    f"{self._consecutive_failure_count}/{MAX_CONSECUTIVE_FAILURES}): {e}",
                )
            return None

    def _invalidate(self) -> None:
        self._calibration_generation += 1
        self._source_calibration = None
        self._is_valid = False
        self._triangulator = None
        self._calibration = None
        self._calibration_path = None
        self._subset_triangulator_cache.clear()
        self._binding = None
        self._binding_key = None
        self._binding_reported_key = None
        # Preserve _calibration_file_mtime so we can detect when the file changes
