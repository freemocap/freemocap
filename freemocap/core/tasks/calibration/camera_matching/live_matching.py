"""Pipeline-owned background matching with bounded observation storage."""

from concurrent.futures import Future, ThreadPoolExecutor
from collections.abc import Mapping
import logging

from skellytracker.core.data_primitives.observation import Observation

from freemocap.core.tasks.calibration.camera_matching.matching_evaluation import match_camera_geometry
from freemocap.core.tasks.calibration.camera_matching.matching_lifecycle import MatchingAttempt, MatchingLifecycle, MatchingLifecycleState
from freemocap.core.tasks.calibration.camera_matching.matching_models import (
    CameraMatchingConfig,
    CameraMatchingRequest,
    CameraMatchingResult,
    CameraMatchingStatus,
    format_matching_result,
)
from freemocap.core.tasks.calibration.camera_matching.observation_sampling import MatchingSampleLayout, MatchingSampleWindow, select_matching_point_names
from freemocap.core.tasks.calibration.shared.calibration_state import CalibrationStateTracker

logger = logging.getLogger(__name__)


class LiveGeometryMatcher:
    """Matches the cameras once per calibration, in a thread of its own; exceptions propagate through future.result()."""

    def __init__(self, *, calibration: CalibrationStateTracker, camera_indices: Mapping[str, int]) -> None:
        self._calibration = calibration
        self._camera_indices = dict(camera_indices)
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="CameraGeometryMatching")
        self._lifecycle = MatchingLifecycle()
        self._window: MatchingSampleWindow | None = None
        self._future: Future[CameraMatchingResult] | None = None
        self._attempt: MatchingAttempt | None = None
        self._logged_status: CameraMatchingStatus | None = None
        self._key: tuple[int, CameraMatchingConfig] | None = None
        self._image_sizes: tuple[tuple[int, int], ...] | None = None

    def reset(self) -> bool:
        """Discard accumulated samples and re-arm matching after source geometry changes."""
        self._lifecycle.reset()
        self._window = None
        self._logged_status = None
        self._image_sizes = None
        return self._calibration.reset_matching(camera_indices=self._camera_indices)

    def update(self, *, observations: dict[str, Observation], config: CameraMatchingConfig, elapsed_seconds: float) -> bool:
        key = (self._calibration.generation, config)
        changed = False
        if key != self._key:
            changed = self.reset()
            self._key = key
        if self._future is not None and self._future.done():
            result = self._future.result()
            if self._attempt is None:
                raise ValueError("Matching worker completed without an owned attempt")
            if self._lifecycle.finish(attempt=self._attempt, result=result):
                self._log(result=result, config=config)
                matching_changed = self._calibration.apply_matching(
                    source_ids=tuple(self._camera_indices), result=result, failure_policy=config.failure_policy)
                changed = changed or matching_changed
            self._future = None
            self._attempt = None
        if set(observations) == set(self._camera_indices):
            observed_sizes = tuple(observations[source].image_size[::-1] for source in self._camera_indices)
            if self._image_sizes is not None and observed_sizes != self._image_sizes:
                changed = self.reset() or changed
            self._image_sizes = observed_sizes
        if (not config.automatically_match or self._calibration.calibration is None
                or self._lifecycle.state in (MatchingLifecycleState.DONE, MatchingLifecycleState.SUSPENDED)
                or set(observations) != set(self._camera_indices) or len(observations) < 2):
            return changed
        if any(len(stage.bounding_boxes) > 1 for observation in observations.values() for stage in observation.stages.values()):
            return changed
        if self._window is None:
            names = select_matching_point_names(frames=[observations], minimum_visibility=config.minimum_point_visibility)
            if not names:
                return changed
            self._window = MatchingSampleWindow(
                layout=MatchingSampleLayout(
                    source_ids=tuple(self._camera_indices), point_names=names,
                    image_sizes=tuple(observations[source].image_size[::-1] for source in self._camera_indices),
                    minimum_visibility=config.minimum_point_visibility,
                ),
                capacity=max(24, config.minimum_frames * 2), interval_seconds=0.2,
            )
        if not self._window.append(observations=observations, elapsed_seconds=elapsed_seconds) or self._future is not None:
            return changed
        pixels = self._window.snapshot()
        if pixels.shape[1] < max(24, config.minimum_frames * 2):
            return changed
        cameras = tuple(self._calibration.calibration.cameras)
        if len(cameras) < len(self._camera_indices):
            result = CameraMatchingResult(status=CameraMatchingStatus.POOR, assignment=None, fitness=None, search=None)
            self._lifecycle.finish(attempt=self._lifecycle.begin(), result=result)
            self._log(result=result, config=config)
            matching_changed = self._calibration.apply_matching(
                source_ids=tuple(self._camera_indices), result=result, failure_policy=config.failure_policy)
            return changed or matching_changed
        by_id = {camera.id: index for index, camera in enumerate(cameras)}
        binding = self._calibration.binding
        initial = tuple(by_id[binding.by_live_id[source].id] for source in self._camera_indices) if binding is not None and binding.applicable else None
        request = CameraMatchingRequest(
            source_ids=tuple(self._camera_indices), image_sizes=self._window.layout.image_sizes,
            cameras=cameras, pixels=pixels, initial_assignment=initial, config=config,
        )
        self._attempt = self._lifecycle.begin()
        if self._logged_status is None:
            initial_pairs = "none" if initial is None else ", ".join(
                f"{source} -> {cameras[index].id}"
                for source, index in zip(self._camera_indices, initial, strict=True))
            logger.info(
                "Camera matching sample: %s frames, %s points | initial: %s",
                pixels.shape[1], len(self._window.layout.point_names), initial_pairs,
            )
        self._future = self._executor.submit(match_camera_geometry, request=request)
        self._window.clear()
        return changed

    def _log(self, *, result: CameraMatchingResult, config: CameraMatchingConfig) -> None:
        # Too little evidence is tried again every few seconds, and only worth saying once.
        if result.status is self._logged_status:
            return
        self._logged_status = result.status
        message = format_matching_result(
            result=result,
            source_ids=tuple(self._camera_indices),
            cameras=tuple(self._calibration.calibration.cameras),
            config=config,
        )
        logger.info("%s\n", message)

    def close(self) -> None:
        self._executor.shutdown(wait=True, cancel_futures=True)
        if self._future is not None and not self._future.cancelled():
            self._future.result()
