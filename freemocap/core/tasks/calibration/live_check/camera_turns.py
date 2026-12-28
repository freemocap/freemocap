"""The reprojection error of calibrated cameras on points they see together, and the turn of each camera that lowers it most."""

from collections.abc import Sequence
from dataclasses import dataclass

import cv2
import numpy as np
from numpy.typing import NDArray

from freemocap.core.tasks.calibration.shared.camera_model import CameraModel

MAX_STEPS = 8
PROBE_RAD = 1e-4
SMALLEST_STEP_RAD = 3e-4
MIN_DEPTH_MM = 1.0


@dataclass(frozen=True, slots=True)
class CameraTurn:
    camera: int
    """Its place among the cameras that were given."""
    degrees: NDArray[np.float64]
    """What brings it back to where the calibration has it, about its own axes: up, right and clockwise, seen from behind."""
    error_px: float
    """The median reprojection error of all cameras after it."""
    errors_px: NDArray[np.float64]
    """(cameras, frames, points), NaN where a camera did not see the point together with another."""


class SharedPoints:
    """Every point that two or more cameras see at once, placed in 3D by those that see it.

    A camera that no longer stands the way it was calibrated raises the error of the others too, since they share the
    points. The turn that takes the error of all of them back down tells it apart.
    """

    def __init__(self, *, cameras: Sequence[CameraModel], pixels: NDArray[np.float64]) -> None:
        """`pixels` is (cameras, frames, points, 2), NaN where a camera does not see a point."""
        directions = np.stack([
            camera.intrinsics.directions(seen.reshape(-1, 2)) for camera, seen in zip(cameras, pixels, strict=True)
        ])
        seen = np.isfinite(directions).all(axis=-1)
        shared = seen.sum(axis=0) >= 2
        if not shared.any():
            raise ValueError("No point is seen by two cameras")
        self._seen = seen[:, shared]
        self._shared = shared.reshape(pixels.shape[1:3])
        self._directions = np.where(self._seen[..., None], directions[:, shared], 0.0)
        self._focal_px = np.array([[camera.intrinsics.fx, camera.intrinsics.fy] for camera in cameras])
        self._rotations = np.stack([camera.extrinsics.rotation_matrix for camera in cameras])
        self._translations = np.stack([camera.extrinsics.translation for camera in cameras])
        # Pixels, not angles: a far camera's pixel covers more of the room, so it says less about where a point is.
        self._weights = np.ones(self._seen.shape)
        depths = np.einsum("cj,nj->cn", self._rotations[:, 2], self._solved(*self._equations())) + self._translations[:, 2:]
        self._weights = 1.0 / np.maximum(np.abs(depths), MIN_DEPTH_MM)
        self._normal, self._target = self._equations()
        self._errors = self._misses(self._solved(self._normal, self._target), self._rotations, self._translations)

    def error_px(self) -> float:
        return self._median(self._errors)

    def errors_px(self) -> NDArray[np.float64]:
        """(cameras, frames, points) reprojection error magnitudes, NaN where not shared."""
        errors_px = np.full((len(self._seen), *self._shared.shape), np.nan)
        errors_px[:, self._shared] = np.where(self._seen, np.linalg.norm(self._errors, axis=-1), np.nan)
        return errors_px

    def best_turn(self, camera: int, *, start_degrees: NDArray[np.float64] | None = None) -> CameraTurn:
        """Gauss-Newton on the three angles of one camera, its place unchanged, with the points placed anew each time."""
        others = self._normal.sum(axis=0) - self._normal[camera], self._target.sum(axis=0) - self._target[camera]
        turn = np.zeros(3) if start_degrees is None else np.deg2rad(start_degrees)
        errors = self._misses_after(camera, turn, others=others)
        # Over a few degrees the slopes hardly change, and working them out is most of the cost.
        slopes = np.stack([
            (self._misses_after(camera, turn + probe, others=others) - errors) / PROBE_RAD for probe in PROBE_RAD * np.eye(3)
        ], axis=-1)
        for _ in range(MAX_STEPS):
            # Cauchy: the further off a point is, the less it pulls. Nearly half of them may be made up.
            size = np.linalg.norm(errors, axis=-1)
            scale = max(1.5 * float(np.median(size[self._seen])), 1e-9)
            trusted = slopes / (1.0 + (size / scale) ** 2)[..., None, None]
            step = np.linalg.lstsq(
                np.einsum("cnki,cnkj->ij", trusted, slopes), -np.einsum("cnki,cnk->i", trusted, errors), rcond=1e-9)[0]
            turn = turn + step
            errors = self._misses_after(camera, turn, others=others)
            if np.linalg.norm(step) < SMALLEST_STEP_RAD:
                break
        errors_px = np.full((len(self._seen), *self._shared.shape), np.nan)
        errors_px[:, self._shared] = np.where(self._seen, np.linalg.norm(errors, axis=-1), np.nan)
        return CameraTurn(camera=camera, degrees=np.rad2deg(turn), error_px=self._median(errors), errors_px=errors_px)

    def _misses_after(
        self, camera: int, turn: NDArray[np.float64], *, others: tuple[NDArray[np.float64], NDArray[np.float64]],
    ) -> NDArray[np.float64]:
        """Everyone's misses once one camera is turned on the spot. `others` is what the pixels of the rest say about the points."""
        rotations, translations = self._rotations.copy(), self._translations.copy()
        rotations[camera] = cv2.Rodrigues(turn)[0] @ self._rotations[camera]
        translations[camera] = rotations[camera] @ self._rotations[camera].T @ self._translations[camera]
        normal, target = self._equations_of(camera, rotations[camera], translations[camera])
        return self._misses(_solve(others[0] + normal, others[1] + target), rotations, translations)

    def _equations(self) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
        """Per camera and point, what its pixel says about the point: normal @ point = target, in least squares."""
        pairs = [self._equations_of(*camera) for camera in zip(range(len(self._seen)), self._rotations, self._translations)]
        return np.stack([normal for normal, _ in pairs]), np.stack([target for _, target in pairs])

    def _equations_of(
        self, camera: int, rotation: NDArray[np.float64], translation: NDArray[np.float64],
    ) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
        directions = self._directions[camera]
        weights = (self._weights[camera] * self._seen[camera])[:, None] * self._focal_px[camera]
        rows = weights[..., None] * (rotation[:2] - directions[..., None] * rotation[2])
        values = weights * (directions * translation[2] - translation[:2])
        return np.einsum("nki,nkj->nij", rows, rows), np.einsum("nki,nk->ni", rows, values)

    def _solved(self, normal: NDArray[np.float64], target: NDArray[np.float64]) -> NDArray[np.float64]:
        return _solve(normal.sum(axis=0), target.sum(axis=0))

    def _misses(
        self, points: NDArray[np.float64], rotations: NDArray[np.float64], translations: NDArray[np.float64],
    ) -> NDArray[np.float64]:
        """(cameras, points, 2) pixels from each direction to where its point projects, zero where a camera saw nothing."""
        placed = np.einsum("cij,nj->cni", rotations, points) + translations[:, None]
        depths = np.where(np.abs(placed[..., 2:]) < MIN_DEPTH_MM, MIN_DEPTH_MM, placed[..., 2:])
        return np.where(self._seen[..., None], (placed[..., :2] / depths - self._directions) * self._focal_px[:, None], 0.0)

    def _median(self, misses: NDArray[np.float64]) -> float:
        return float(np.median(np.linalg.norm(misses, axis=-1)[self._seen]))


def _solve(normal: NDArray[np.float64], target: NDArray[np.float64]) -> NDArray[np.float64]:
    """Two rays that run side by side leave the depth open; the tiny diagonal keeps such a point finite."""
    steady = 1e-12 * np.trace(normal, axis1=-2, axis2=-1)[:, None, None] * np.eye(3)
    return np.linalg.solve(normal + steady, target[..., None])[..., 0]
