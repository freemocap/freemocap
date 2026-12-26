"""While live tracking runs: does the loaded calibration still fit what the cameras see, and which camera to nudge if not."""

import logging
from collections import deque
from collections.abc import Mapping, Sequence
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray
from skellycam.core.types.type_overloads import CameraIdString
from skellytracker.core.data_primitives.observation import Observation

from freemocap.core.tasks.calibration.live_check.camera_turns import CameraTurn, SharedPoints
from freemocap.core.tasks.calibration.live_check.check_status import CalibrationCheck, CameraNudge
from freemocap.core.tasks.calibration.shared.calibration_state import CalibrationStateTracker
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tracking.observation_arrays import (
    aligned_coordinates,
    ambiguous_instances,
    collected_point_names,
    observation_arrays,
)
from freemocap.core.tracking.tracker_factory import CHARUCO_STAGE_NAME

logger = logging.getLogger(__name__)

SAMPLE_INTERVAL_S = 0.2
WINDOW_SAMPLES = 15
MIN_SAMPLES = 10
MAX_SAMPLE_AGE_S = 6.0
CHECK_INTERVAL_S = 1.0
AGREEING_CHECKS = 2

MIN_SHARED_POINTS = 30
# A camera that saw much less than the others would not show in a median over all of them.
MIN_SHARE = 1 / 3
MAX_POINTS = 40
MIN_DISTANCE = 0.02

# Errors as a share of the image diagonal, so 3 and 15 px at 1280 x 720. All set on recordings of real cameras: a
# calibration that fits never gets there, and with one camera turned by 1 degree a person nearly always shows it.
HIGH_TURN_DEGREES = 0.6
HIGH_IMPROVEMENT = 0.2
HIGH_ERROR = 0.002
# Several cameras at once: no single turn helps, but nobody is ever detected this badly.
HOPELESS_ERROR = 0.01
MAX_NUDGE_DEGREES = 10.0

Detections = Mapping[CameraIdString, Sequence[Observation]]
"""What each camera detected in one frame, a person and a board apart."""


@dataclass(frozen=True, slots=True)
class Measurement:
    reprojection_error_px: float
    is_high: bool
    camera_ids: tuple[CameraIdString, ...]
    nudges: tuple[CameraNudge, ...]


def measure(
    *, cameras: Mapping[CameraIdString, CameraModel], frames: Sequence[Detections], minimum_visibility: float,
) -> Measurement | None:
    """None without enough points that three cameras saw at once, or both if there are only two.

    A camera turned towards or away from the only other one that sees a point does not raise its error at all.
    """
    views = max(2, min(3, len(cameras)))
    board, rest = _detected_pixels(camera_ids=tuple(cameras), frames=frames, minimum_visibility=minimum_visibility)
    # A board corner is found ten times as precisely as a joint, and together the joints would drown it.
    seen_by = [len(_seen_together(pixels, views=views)[0]) for pixels in (board, rest)]
    pixels = board if seen_by[0] >= max(seen_by[1], views) else rest
    models = list(cameras.values())
    diagonals = np.array([np.hypot(*camera.image_size) for camera in models])
    seeing, together = _seen_together(pixels, views=views)
    seeing, pixels = _seen_together(pixels[:, :, _points_apart(together, diagonals[seeing])], views=views)
    if len(seeing) < views:
        return None
    error_px, turns = _best_turns(cameras=[models[index] for index in seeing], pixels=pixels)
    diagonal = float(diagonals[seeing].mean())
    high_px, hopeless_px = HIGH_ERROR * diagonal, HOPELESS_ERROR * diagonal
    explained = (
        error_px >= high_px and turns[0].error_px <= (1 - HIGH_IMPROVEMENT) * error_px
        and np.linalg.norm(turns[0].degrees) >= HIGH_TURN_DEGREES
    )
    ids = tuple(tuple(cameras)[index] for index in seeing)
    return Measurement(
        reprojection_error_px=error_px, is_high=bool(explained or error_px > hopeless_px), camera_ids=ids,
        nudges=tuple(
            _nudge(turn, ids[turn.camera]) for turn in turns
            if turn.error_px <= min(1.15 * turns[0].error_px + 0.05, hopeless_px)
            and np.linalg.norm(turn.degrees) <= MAX_NUDGE_DEGREES
        ) if explained else (),
    )


def _best_turns(*, cameras: Sequence[CameraModel], pixels: NDArray[np.float64]) -> tuple[float, list[CameraTurn]]:
    """The error as it is and the best turn of each camera, the best camera first, without the points nobody really saw.

    A pose detector is just as sure of legs behind a desk, but puts them somewhere else in every image. No turn makes
    such points agree, while it does for all the others at once.
    """
    points = SharedPoints(cameras=cameras, pixels=pixels)
    turns = [points.best_turn(camera) for camera in range(len(cameras))]
    best = min((turn.errors_px for turn in turns), key=_agreed_error)
    per_point = np.array([
        np.median(seen[np.isfinite(seen)]) if np.isfinite(seen).any() else np.inf for seen in best.reshape(-1, best.shape[-1]).T
    ])
    agreeing = per_point <= 3 * _agreed_error(best) + 1
    if not agreeing.all():
        points = SharedPoints(cameras=cameras, pixels=pixels[:, :, agreeing])
        turns = [points.best_turn(turn.camera, start_degrees=turn.degrees) for turn in turns]
    return points.error_px(), sorted(turns, key=lambda turn: turn.error_px)


def _agreed_error(errors_px: NDArray[np.float64]) -> float:
    """The median of the better half or so: what stays when the other points are made up."""
    return float(np.quantile(errors_px[np.isfinite(errors_px)], 0.3))


def _nudge(turn: CameraTurn, camera_id: CameraIdString) -> CameraNudge:
    up, right, clockwise = map(float, turn.degrees)
    return CameraNudge(camera_id=camera_id, right_degrees=right, up_degrees=up, clockwise_degrees=clockwise,
                       reprojection_error_px=turn.error_px)


def _detected_pixels(
    *, camera_ids: tuple[CameraIdString, ...], frames: Sequence[Detections], minimum_visibility: float,
) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
    """(cameras, frames, points, 2) of the corners of the board, and of everything else but its markers."""
    names = collected_point_names(seen for frame in frames for detected in frame.values() for seen in detected)
    pixels = np.full((len(camera_ids), len(frames), len(names), 2), np.nan)
    for index, frame in enumerate(frames):
        for camera, camera_id in enumerate(camera_ids):
            for seen in frame.get(camera_id, ()):
                found = aligned_coordinates(observation_arrays(seen), point_names=names, image_only=True,
                                            minimum_visibility=minimum_visibility, require_all=False)
                is_found = np.isfinite(found).all(axis=-1)
                pixels[camera, index, is_found] = found[is_found]
    of_board = np.array([name.startswith(f"{CHARUCO_STAGE_NAME}.") for name in names], dtype=bool)
    is_corner = np.array(["CharucoCorner-" in name for name in names], dtype=bool)
    return pixels[:, :, of_board & is_corner], pixels[:, :, ~of_board]


def _seen_together(pixels: NDArray[np.float64], *, views: int) -> tuple[NDArray[np.int64], NDArray[np.float64]]:
    """The cameras that saw enough points at least `views` at a time, and these points, NaN elsewhere.

    Looked at again without each camera that is left out: the others may have shared their points only with that one.
    """
    seeing = np.arange(len(pixels))
    while True:
        seen = np.isfinite(pixels[seeing][..., 0])
        together = seen & (seen.sum(axis=0) >= views)
        shared = together.sum(axis=(1, 2))
        enough = shared >= max(MIN_SHARED_POINTS, MIN_SHARE * shared.max(initial=0))
        if enough.all():
            return seeing, np.where(together[..., None], pixels[seeing], np.nan)
        seeing = seeing[enough]


def _points_apart(pixels: NDArray[np.float64], diagonals: NDArray[np.float64]) -> NDArray[np.int64]:
    """Which points to use: far from each other in the images, starting from the one that is seen most.

    A face of 68 points covers so little of the image that it hardly shows a turn, and its points sit elsewhere on the
    head for each camera. Distances are shares of each camera's image diagonal.
    """
    seen = np.isfinite(pixels[..., 0])
    count = seen.sum(axis=(0, 1))
    if not count.any():
        return np.empty(0, dtype=np.int64)
    candidates = np.flatnonzero(count >= 0.5 * count.max())
    places, seen = np.nan_to_num(pixels[:, :, candidates]) / diagonals[:, None, None, None], seen[:, :, candidates]
    chosen, nearest = [int(np.argmax(count[candidates]))], np.full(len(candidates), np.inf)
    while len(chosen) < min(MAX_POINTS, len(candidates)):
        last = chosen[-1:]
        together = seen & seen[:, :, last]
        distance = np.linalg.norm(places - places[:, :, last], axis=-1)
        nearest = np.minimum(nearest, (distance * together).sum(axis=(0, 1)) / np.maximum(together.sum(axis=(0, 1)), 1))
        nearest[chosen] = 0
        if nearest.max() < MIN_DISTANCE:
            break
        chosen.append(int(np.argmax(nearest)))
    return candidates[chosen]


class LiveCalibrationCheck:
    """Measures the last seconds once a second in a thread of its own. Its last word stays until there is a newer one."""

    def __init__(self, *, calibration: CalibrationStateTracker) -> None:
        self._calibration = calibration
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="CalibrationCheck")
        self._start_over(None)

    def _start_over(self, measured: tuple | None) -> None:
        self._measured = measured
        self._frames: deque[tuple[float, Detections]] = deque(maxlen=WINDOW_SAMPLES)
        self._future: Future[Measurement | None] | None = None
        self._last_check_s = -np.inf
        self._disagreeing = 0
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
        measured = (self._calibration.generation, tuple((camera_id, camera.id) for camera_id, camera in cameras.items()))
        if measured != self._measured:
            self._start_over(measured)
        if len(cameras) < 2:
            return
        self._take_in_measurement()
        if self._frames and capture_time_s < self._frames[-1][0]:
            self._frames.clear()
            self._last_check_s = -np.inf
        if (observations and not any(ambiguous_instances(seen) for detected in observations.values() for seen in detected)
                and (not self._frames or capture_time_s - self._frames[-1][0] >= SAMPLE_INTERVAL_S)):
            self._frames.append((capture_time_s, dict(observations)))
        while self._frames and capture_time_s - self._frames[0][0] > MAX_SAMPLE_AGE_S:
            self._frames.popleft()
        if (self._future is None and len(self._frames) >= MIN_SAMPLES
                and capture_time_s - self._last_check_s >= CHECK_INTERVAL_S):
            self._last_check_s = capture_time_s
            self._future = self._executor.submit(
                measure, cameras=cameras, frames=[frame for _, frame in self._frames], minimum_visibility=minimum_visibility)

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
        checked = set() if is_high or was_high or self.latest is None else set(self.latest.checked_camera_ids)
        self.latest = CalibrationCheck(
            reprojection_error_px=found.reprojection_error_px, is_high=is_high,
            checked_camera_ids=() if is_high else tuple(
                camera_id for camera_id, _ in self._measured[1]
                if camera_id in checked or (camera_id in found.camera_ids and not found.is_high)),
            nudges=(found.nudges if found.is_high else self.latest.nudges) if is_high else (),
        )

    def close(self) -> None:
        self._executor.shutdown(wait=False, cancel_futures=True)
