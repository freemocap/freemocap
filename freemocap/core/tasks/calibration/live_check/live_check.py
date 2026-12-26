"""While live tracking runs: does the loaded calibration still fit what the cameras see, and which camera to nudge if not."""

import logging
from collections import deque
from collections.abc import Sequence
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import replace

import numpy as np
from numpy.typing import NDArray
from skellycam.core.types.type_overloads import CameraIdString  # noqa: TC002 -- beartype resolves it at runtime

from freemocap.core.tasks.calibration.live_check.check_status import CalibrationCheck
from freemocap.core.tasks.calibration.live_check.measurement import Detections, Measurement, measure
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
# A camera may have been knocked so far that it sees nobody any more, which no measurement shows.
MAX_FIT_AGE_S = 300.0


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

    def __init__(self, *, calibration: CalibrationStateTracker) -> None:
        self._calibration = calibration
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="CalibrationCheck")
        self._generation = -1
        self._bound: dict[CameraIdString, CameraIdString] = {}
        self._rig = np.empty(0)
        self._start_over()

    def _start_over(self) -> None:
        self._frames: deque[tuple[float, Detections]] = deque(maxlen=WINDOW_SAMPLES)
        self._future: Future[Measurement | None] | None = None
        self._now_s = -np.inf
        self._last_check_s = -np.inf
        self._disagreeing = 0
        # When each camera was last seen to fit, since the error was last high.
        self._fitted_s: dict[CameraIdString, float] = {}
        # The alarm lasts until they are seen to fit again.
        self._suspects: set[CameraIdString] = set()
        self._has_failed = False
        self.latest: CalibrationCheck | None = None

    def update(self, *, observations: Detections, minimum_visibility: float, capture_time_s: float) -> None:
        """Takes the points as detected: smoothing lets each camera lag by its own amount, which looks like a turned one.

        By the time of capture, so that a slow computer does not shorten the movement a measurement is made of.
        """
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
            self._fitted_s = dict.fromkeys(self._fitted_s, capture_time_s)
        self._now_s = capture_time_s
        self._take_in_measurement()
        if self.latest is not None:
            fitting = tuple(camera_id for camera_id in self._bound if camera_id in self._fitted_s
                            and capture_time_s - self._fitted_s[camera_id] <= MAX_FIT_AGE_S)
            if fitting != self.latest.checked_camera_ids:
                self.latest = replace(self.latest, checked_camera_ids=fitting)
        if (observations and not any(ambiguous_instances(seen) for detected in observations.values() for seen in detected)
                and (not self._frames or capture_time_s - self._frames[-1][0] >= SAMPLE_INTERVAL_S)):
            self._frames.append((capture_time_s, dict(observations)))
        while self._frames and capture_time_s - self._frames[0][0] > MAX_SAMPLE_AGE_S:
            self._frames.popleft()
        if (self._future is None and len(self._frames) >= MIN_SAMPLES
                and capture_time_s - self._last_check_s >= CHECK_INTERVAL_S):
            self._last_check_s = capture_time_s
            self._future = self._executor.submit(
                measure, cameras=cameras, frames=[frame for _, frame in self._frames], minimum_visibility=minimum_visibility,
                was_high=self.latest is not None and self.latest.is_high)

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
        if was_high and not found.is_high and not self._suspects <= set(found.camera_ids):
            return
        self._disagreeing = self._disagreeing + 1 if found.is_high != was_high else 0
        is_high = found.is_high if self._disagreeing >= AGREEING_CHECKS else was_high
        if is_high != was_high:
            self._disagreeing = 0
        if is_high and found.is_high:
            self._suspects = {nudge.camera_id for nudge in found.nudges} or set(found.camera_ids)
        if is_high:
            self._fitted_s.clear()
        # Two cameras never show that they fit: one may be turned towards or away from the other.
        elif not found.is_high and len(found.camera_ids) > 2:
            self._fitted_s.update(dict.fromkeys(found.camera_ids, self._now_s))
        self.latest = CalibrationCheck(
            reprojection_error_px=found.reprojection_error_px, is_high=is_high, checked_camera_ids=(),
            nudges=(found.nudges if found.is_high else self.latest.nudges) if is_high else (),
        )

    def close(self) -> None:
        self._executor.shutdown(wait=False, cancel_futures=True)
