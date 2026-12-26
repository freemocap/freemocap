"""One measurement of how well a calibration fits what the cameras detected, and the camera to nudge if it does not."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray
from skellycam.core.types.type_overloads import CameraIdString
from skellytracker.core.data_primitives.observation import Observation

from freemocap.core.tasks.calibration.live_check.camera_turns import CameraTurn, SharedPoints
from freemocap.core.tasks.calibration.live_check.check_status import CameraNudge
from freemocap.core.tasks.calibration.live_check.same_person import see_the_same_person
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tracking.observation_arrays import aligned_coordinates, collected_point_names, observation_arrays
from freemocap.core.tracking.tracker_factory import CHARUCO_STAGE_NAME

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
