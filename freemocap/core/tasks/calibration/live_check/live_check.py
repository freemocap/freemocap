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
from freemocap.core.tasks.calibration.live_check.same_person import see_the_same_person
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
# Share of the image diagonal from one sample to the next.
MAX_BOARD_STEP = 0.02

# Errors as a share of the image diagonal: at 1280 x 720 that is 3, 15 and 4 px. All set on recordings of real cameras:
# a calibration that fits never gets there, and with one of three cameras turned by 1 degree it always does.
HIGH_TURN_DEGREES = 0.6
HIGH_IMPROVEMENT = 0.2
HIGH_ERROR = 0.002
# Several cameras at once: no single turn helps, but no person is ever detected this badly, and no board.
HOPELESS_ERROR = 0.01
HOPELESS_BOARD_ERROR = 0.003
# An alarm ends at two thirds of all these, or a small bump would switch it on and off.
ENDS_AT = 2 / 3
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
    was_high: bool = False,
) -> Measurement | None:
    """None without enough points that three cameras saw at once, or both if there are only two, or of different people.

    A camera turned towards or away from the only other one that sees a point does not raise its error at all.
    """
    views = max(2, min(3, len(cameras)))
    models = list(cameras.values())
    diagonals = np.array([np.hypot(*camera.image_size) for camera in models])
    board, rest = _detected_pixels(cameras=cameras, frames=frames, minimum_visibility=minimum_visibility)
    board = _held_still(board, diagonals)
    # A board corner is found ten times as precisely as a joint, and together the joints would drown it.
    seen_by = [len(_seen_together(pixels, views=views)[0]) for pixels in (board, rest)]
    is_board = seen_by[0] >= max(seen_by[1], views)
    seeing, together = _seen_together(board if is_board else rest, views=views)
    kept, pixels = _seen_together(together[:, :, _points_apart(together, diagonals[seeing])], views=views)
    seeing = seeing[kept]
    fit = _best_turns(cameras=[models[index] for index in seeing], pixels=pixels, views=views)
    if fit is None:
        return None
    error_px, fitted, turns = fit
    camera_ids = tuple(tuple(cameras)[index] for index in seeing[fitted])
    diagonal, best = float(diagonals[seeing[fitted]].mean()), turns[0]
    ease = ENDS_AT if was_high else 1.0
    hopeless_px = (HOPELESS_BOARD_ERROR if is_board else HOPELESS_ERROR) * diagonal
    explained = (
        # Some turn lowers the error of two cameras whatever is the matter with it.
        len(camera_ids) > 2 and error_px >= ease * HIGH_ERROR * diagonal
        and best.error_px <= min((1 - ease * HIGH_IMPROVEMENT) * error_px, hopeless_px)
        and np.linalg.norm(best.degrees) >= ease * HIGH_TURN_DEGREES
    )
    is_high = bool(explained or error_px > ease * hopeless_px)
    if is_high and not is_board and not see_the_same_person(cameras=[models[index] for index in seeing], pixels=pixels):
        return None
    return Measurement(
        reprojection_error_px=error_px, is_high=is_high, camera_ids=camera_ids,
        nudges=tuple(
            _nudge(turn, camera_ids[turn.camera]) for turn in turns
            if turn.error_px <= min(1.15 * best.error_px + 0.05, hopeless_px)
            and np.linalg.norm(turn.degrees) <= MAX_NUDGE_DEGREES
        ) if explained else (),
    )


def _best_turns(
    *, cameras: Sequence[CameraModel], pixels: NDArray[np.float64], views: int,
) -> tuple[float, NDArray[np.int64], list[CameraTurn]] | None:
    """The error as it is, the cameras that share enough points, and the best turn of each, the best camera first.

    Without the points nobody really saw. A pose detector is just as sure of legs behind a desk, but puts them somewhere
    else in every image. No turn makes such points agree, while it does for all the others at once.
    """
    fitted = np.arange(len(cameras))
    if len(fitted) < views:
        return None
    points = SharedPoints(cameras=cameras, pixels=pixels)
    turns = [points.best_turn(camera) for camera in range(len(cameras))]
    best = min((turn.errors_px for turn in turns), key=_agreed_error)
    per_point = np.array([
        np.median(seen[np.isfinite(seen)]) if np.isfinite(seen).any() else np.inf for seen in best.reshape(-1, best.shape[-1]).T
    ])
    agreeing = per_point <= 3 * _agreed_error(best) + 1
    if not agreeing.all():
        fitted, pixels = _seen_together(pixels[:, :, agreeing], views=views)
        if len(fitted) < views:
            return None
        points = SharedPoints(cameras=[cameras[index] for index in fitted], pixels=pixels)
        turns = [points.best_turn(camera, start_degrees=turns[index].degrees) for camera, index in enumerate(fitted)]
    return points.error_px(), fitted, sorted(turns, key=lambda turn: turn.error_px)


def _agreed_error(errors_px: NDArray[np.float64]) -> float:
    """The median of the better half or so: what stays when the other points are made up."""
    return float(np.quantile(errors_px[np.isfinite(errors_px)], 0.3))


def _nudge(turn: CameraTurn, camera_id: CameraIdString) -> CameraNudge:
    up, right, clockwise = map(float, turn.degrees)
    return CameraNudge(camera_id=camera_id, right_degrees=right, up_degrees=up, clockwise_degrees=clockwise,
                       reprojection_error_px=turn.error_px)


def _detected_pixels(
    *, cameras: Mapping[CameraIdString, CameraModel], frames: Sequence[Detections], minimum_visibility: float,
) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
    """(cameras, frames, points, 2) of the corners of the board, and of everything else but its markers.

    Without those past the reach of a lens model: they say nothing about where a camera looks.
    """
    names = collected_point_names(seen for frame in frames for detected in frame.values() for seen in detected)
    pixels = np.full((len(cameras), len(frames), len(names), 2), np.nan)
    for index, frame in enumerate(frames):
        for camera, camera_id in enumerate(cameras):
            for seen in frame.get(camera_id, ()):
                found = aligned_coordinates(observation_arrays(seen), point_names=names, image_only=True,
                                            minimum_visibility=minimum_visibility, require_all=False)
                is_found = np.isfinite(found).all(axis=-1)
                pixels[camera, index, is_found] = found[is_found]
    for camera, detected in zip(cameras.values(), pixels, strict=True):
        directions = camera.intrinsics.directions(detected.reshape(-1, 2)).reshape(detected.shape)
        detected[~np.isfinite(directions).all(axis=-1)] = np.nan
    of_board = np.array([name.startswith(f"{CHARUCO_STAGE_NAME}.") for name in names], dtype=bool)
    is_corner = np.array(["CharucoCorner-" in name for name in names], dtype=bool)
    return pixels[:, :, of_board & is_corner], pixels[:, :, ~of_board]


def _held_still(board: NDArray[np.float64], diagonals: NDArray[np.float64]) -> NDArray[np.float64]:
    """Without the corners of a board on the move: cameras some milliseconds apart see them in different places."""
    steps = np.linalg.norm(np.diff(board, axis=1), axis=-1) / diagonals[:, None, None]
    is_still = np.zeros(board.shape[:3], dtype=bool)
    is_still[:, 1:] |= steps <= MAX_BOARD_STEP
    is_still[:, :-1] |= steps <= MAX_BOARD_STEP
    return np.where(is_still[..., None], board, np.nan)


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
        bound = {camera_id: camera.id for camera_id, camera in cameras.items()}
        if (self._calibration.generation, bound) != (self._generation, self._bound):
            rig = _rig(tuple(cameras.values()))
            if bound != self._bound or not np.allclose(rig, self._rig, rtol=0, atol=1e-3):
                self._start_over()
            self._generation, self._bound, self._rig = self._calibration.generation, bound, rig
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
        checked = set() if is_high or was_high or self.latest is None else set(self.latest.checked_camera_ids)
        # Two cameras never show that they fit: one may be turned towards or away from the other.
        if not found.is_high and len(found.camera_ids) > 2:
            checked |= set(found.camera_ids)
        self.latest = CalibrationCheck(
            reprojection_error_px=found.reprojection_error_px, is_high=is_high,
            checked_camera_ids=() if is_high else tuple(camera_id for camera_id in self._bound if camera_id in checked),
            nudges=(found.nudges if found.is_high else self.latest.nudges) if is_high else (),
        )

    def close(self) -> None:
        self._executor.shutdown(wait=False, cancel_futures=True)
