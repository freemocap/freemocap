"""While live tracking runs: measure live reprojection error against the loaded calibration."""

import logging
from collections import deque
from collections.abc import Sequence
from concurrent.futures import Future, ThreadPoolExecutor

import numpy as np
from numpy.typing import NDArray
from skellycam.core.types.type_overloads import CameraIdString  # noqa: TC002 -- beartype resolves it at runtime

from freemocap.core.tasks.calibration.live_check.check_status import CalibrationCheck
from freemocap.core.tasks.calibration.live_check.measurement import (
    DEFAULT_HIGH_ERROR_PX,
    Detections,
    Measurement,
    measure,
)
from freemocap.core.tasks.calibration.shared.calibration_state import CalibrationStateTracker
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tracking.observation_arrays import ambiguous_instances

logger = logging.getLogger(__name__)

SAMPLE_INTERVAL_S = 0.2
WINDOW_SAMPLES = 15
MIN_SAMPLES = 10
MAX_SAMPLE_AGE_S = 6.0
CHECK_INTERVAL_S = 1.0
AGREEING_CHECKS = 2


def _rig(cameras: Sequence[CameraModel]) -> NDArray[np.float64]:
    """All that the reprojection error depends on: the lenses, and how the cameras stand to the first one.

    The ground plane is not part of it.
    """
    turns = [camera.extrinsics.rotation_matrix @ cameras[0].extrinsics.rotation_matrix.T for camera in cameras]
    return np.array([np.concatenate([
        camera.intrinsics.to_param_array(), turn.ravel(),
        camera.extrinsics.translation - turn @ cameras[0].extrinsics.translation,
    ]) for camera, turn in zip(cameras, turns, strict=True)])


class LiveCalibrationCheck:
    """Measures the last seconds once a second in a thread of its own. Its last word stays until there is a newer one."""

    def __init__(
        self,
        *,
        calibration: CalibrationStateTracker,
        high_error_px: float = DEFAULT_HIGH_ERROR_PX,
    ) -> None:
        self._calibration = calibration
        self._high_error_px = float(high_error_px)
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="CalibrationCheck")
        self._generation = -1
        self._bound: dict[CameraIdString, CameraIdString] = {}
        self._rig = np.empty(0)
        self._start_over()

    def reset(self) -> None:
        self._start_over()

    def _start_over(self) -> None:
        self._frames: deque[tuple[float, Detections]] = deque(maxlen=WINDOW_SAMPLES)
        self._future: Future[Measurement | None] | None = None
        self._now_s = -np.inf
        self._last_check_s = -np.inf
        self._disagreeing = 0
        self._has_failed = False
        self.latest: CalibrationCheck | None = None

    def update(
        self,
        *,
        observations: Detections,
        minimum_visibility: float,
        capture_time_s: float,
        high_error_px: float | None = None,
    ) -> None:
        """Takes the points as detected: smoothing lets each camera lag by its own amount.

        By the time of capture, so that a slow computer does not shorten the movement a measurement is made of.
        """
        if high_error_px is not None:
            self._high_error_px = float(high_error_px)
        binding = self._calibration.binding if self._calibration.is_applicable() else None
        cameras = {} if binding is None else {
            camera_id: camera for camera_id, camera in binding.by_live_id.items() if camera is not None
        }
        bound = {camera_id: camera.id for camera_id, camera in cameras.items()}
        if (self._calibration.generation, bound) != (self._generation, self._bound):
            rig = _rig(tuple(cameras.values()))
            if bound != self._bound or not np.allclose(rig, self._rig, rtol=0, atol=1e-3):
                self._start_over()
            self._generation, self._bound, self._rig = self._calibration.generation, bound, rig
        if len(cameras) < 2:
            return
        if capture_time_s < self._now_s:  # The capture clock has started over.
            self._frames.clear()
            self._last_check_s = -np.inf
        self._now_s = capture_time_s
        self._take_in_measurement()
        if (observations and not any(ambiguous_instances(seen) for detected in observations.values() for seen in detected)
                and (not self._frames or capture_time_s - self._frames[-1][0] >= SAMPLE_INTERVAL_S)):
            self._frames.append((capture_time_s, dict(observations)))
        while self._frames and capture_time_s - self._frames[0][0] > MAX_SAMPLE_AGE_S:
            self._frames.popleft()
        if (self._future is None and len(self._frames) >= MIN_SAMPLES
                and capture_time_s - self._last_check_s >= CHECK_INTERVAL_S):
            self._last_check_s = capture_time_s
            self._future = self._executor.submit(
                measure,
                cameras=cameras,
                frames=[frame for _, frame in self._frames],
                minimum_visibility=minimum_visibility,
                was_high=self.latest is not None and self.latest.is_high,
                high_error_px=self._high_error_px,
            )

    def _take_in_measurement(self) -> None:
        if self._future is None or not self._future.done():
            return
        future, self._future = self._future, None
        try:
            found = future.result()
        except Exception:
            if not self._has_failed:
                logger.exception("A live calibration check failed; live tracking goes on without it. Said once")
            self._has_failed = True
            return
        if found is None:
            self._disagreeing = 0
            return
        was_high = self.latest is not None and self.latest.is_high
        self._disagreeing = self._disagreeing + 1 if found.is_high != was_high else 0
        is_high = found.is_high if self._disagreeing >= AGREEING_CHECKS else was_high
        if is_high != was_high:
            self._disagreeing = 0
        self.latest = CalibrationCheck(
            reprojection_error_px=found.reprojection_error_px,
            is_high=is_high,
            nudges=(),
        )

    def close(self) -> None:
        self._executor.shutdown(wait=False, cancel_futures=True)
