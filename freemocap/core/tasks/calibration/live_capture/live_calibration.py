"""An estimate of every camera's lens and pose from the board corners of a calibration while it is being recorded.

Arrays in, numbers out: no files, no clock, no threads. `add_frame` runs for every frame. Finding a lens takes too long
for that, so it is handed out as a `LensJob` that can be solved on another thread: `next_lens_job`, `LensJob.solve`,
`use_lens`. The finished calibration does not depend on any of this.
"""

from collections.abc import Sequence
from dataclasses import dataclass

import cv2
import numpy as np
from numpy.typing import NDArray

from freemocap.core.tasks.calibration.live_capture.pose_arrays import average_poses, invert_poses, triangulate
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
from freemocap.core.tasks.calibration.shared.groundplane_math import (
    CharucoGeometryError,
    fit_board_pose_kabsch,
    orient_up_toward_cameras,
)
from freemocap.core.tasks.calibration.shared.shared_views import MIN_CORNERS, count_shared_views

# A frame is kept when the board is this far, in parts of the image diagonal, from where it was in every kept frame.
MIN_MOVE = 0.02
MAX_KEPT_PER_PAIR = 100
MIN_KEPT_PER_PAIR = 3
FIRST_LENS_VIEWS = 4
ENOUGH_LENS_VIEWS = 40
MAX_LENS_VIEWS_PER_SOLVE = 25
MAX_SCORED_FRAMES_PER_CAMERA = 40
# How far, in parts of the board's length, its corners may come out from a flat board of the right size. In 25 calibration
# recordings of three and four cameras it settled at 0.13 or less. Without depth they come out anywhere, and the ground
# plane would take all cameras with it.
MAX_GROUND_ERROR = 0.2
FIRST_FOCAL_LENGTH = 0.75  # of the longest image side
LENS_FLAGS = (
    cv2.CALIB_USE_INTRINSIC_GUESS | cv2.CALIB_FIX_ASPECT_RATIO | cv2.CALIB_FIX_PRINCIPAL_POINT
    | cv2.CALIB_ZERO_TANGENT_DIST | cv2.CALIB_FIX_K2 | cv2.CALIB_FIX_K3
)
# OpenCV's own rule goes on until the last bit stops changing, which takes twice as long for the same lens.
LENS_STOP = (cv2.TERM_CRITERIA_COUNT + cv2.TERM_CRITERIA_EPS, 30, 1e-6)


@dataclass(frozen=True, slots=True)
class LensResult:
    camera: int
    rows: NDArray[np.intp]
    lens: CameraIntrinsics | None
    """None when the views do not settle a focal length, for example because the board always faced the camera."""
    poses: NDArray[np.float64]


@dataclass(frozen=True, slots=True)
class LensJob:
    """Everything one lens needs, copied, so that solving it touches nothing the frame loop uses."""

    camera: int
    rows: NDArray[np.intp]
    views_px: NDArray[np.float64]
    board_corners_mm: NDArray[np.float64]
    image_size: tuple[int, int]

    def solve(self) -> LensResult:
        lens = self._solve_lens()
        poses = np.full((len(self.rows), 4, 4), np.nan)
        if lens is not None:
            poses = np.stack([board_pose(self.board_corners_mm, view, lens) for view in self.views_px])
        return LensResult(camera=self.camera, rows=self.rows, lens=lens, poses=poses)

    def _solve_lens(self) -> CameraIntrinsics | None:
        views = [(np.isfinite(view[:, 0]), view) for view in self._most_different_views()]
        width, height = self.image_size
        focal_length = FIRST_FOCAL_LENGTH * max(width, height)
        guess = np.array([[focal_length, 0, (width - 1) / 2], [0, focal_length, (height - 1) / 2], [0, 0, 1.0]])
        _, matrix, distortion, _, _ = cv2.calibrateCamera(
            [np.float32(self.board_corners_mm[seen]) for seen, _ in views],
            [np.float32(view[seen]).reshape(-1, 1, 2) for seen, view in views],
            (width, height), guess, np.zeros(5), flags=LENS_FLAGS, criteria=LENS_STOP,
        )
        lens = CameraIntrinsics.from_camera_matrix_and_dist(camera_matrix=matrix, dist_coeffs=distortion.ravel()[:4])
        return lens if 0.3 < lens.fx / max(width, height) < 5.0 else None

    def _most_different_views(self) -> NDArray[np.float64]:
        if len(self.views_px) <= MAX_LENS_VIEWS_PER_SOLVE:
            return self.views_px
        flat = np.nan_to_num(self.views_px).reshape(len(self.views_px), -1)
        picked = [0]
        nearest = np.linalg.norm(flat - flat[0], axis=1)
        while len(picked) < MAX_LENS_VIEWS_PER_SOLVE:
            picked.append(int(nearest.argmax()))
            nearest = np.minimum(nearest, np.linalg.norm(flat - flat[picked[-1]], axis=1))
        return self.views_px[picked]


def board_pose(
    board_corners_mm: NDArray[np.float64], corners_px: NDArray[np.float64], lens: CameraIntrinsics,
) -> NDArray[np.float64]:
    """(4, 4) board to camera, NaN when too few corners are visible or no pose fits them."""
    seen = np.isfinite(corners_px[:, 0])
    pose = np.full((4, 4), np.nan)
    if np.count_nonzero(seen) < MIN_CORNERS:
        return pose
    found, turn, shift = cv2.solvePnP(
        board_corners_mm[seen], corners_px[seen].reshape(-1, 1, 2), lens.to_camera_matrix(), lens.to_dist_coeffs_5(),
    )
    if found and np.isfinite(turn).all() and np.isfinite(shift).all():
        pose = np.eye(4)
        pose[:3, :3] = cv2.Rodrigues(turn)[0]
        pose[:3, 3] = shift[:, 0]
    return pose


class LiveCalibration:
    def __init__(self, *, board_corners_mm: NDArray[np.float64], image_sizes: Sequence[tuple[int, int]]) -> None:
        cameras, corners = len(image_sizes), len(board_corners_mm)
        self._board = board_corners_mm
        self._image_sizes = tuple(image_sizes)
        self._diagonal = np.array([np.hypot(width, height) for width, height in image_sizes])
        self.shared_views = np.zeros(cameras, dtype=np.int64)
        """Frames in which this camera and at least one other saw the board."""
        self.pair_views = np.zeros((cameras, cameras), dtype=np.int64)
        """Frames in which both cameras saw the board."""
        self.lenses: list[CameraIntrinsics | None] = [None] * cameras
        self.world_to_camera = np.full((cameras, 4, 4), np.nan)
        self.on_ground_plane = False
        self.kept_frames = 0
        self._corners = np.full((64, cameras, corners, 2), np.nan)
        self._poses = np.full((64, cameras, 4, 4), np.nan)  # board to camera
        self._new_view = np.zeros((64, cameras), dtype=bool)
        self._kept_pair_views = np.zeros((cameras, cameras), dtype=int)
        self._lens_views = np.zeros(cameras, dtype=int)

    @property
    def placed(self) -> NDArray[np.bool_]:
        return np.isfinite(self.world_to_camera[:, 0, 0])

    def add_frame(self, corners_px: NDArray[np.float64]) -> bool:
        """Count one (cameras, corners, 2) frame. True when it shows the board somewhere new and was kept."""
        sees = np.isfinite(corners_px[..., 0]).sum(axis=1) >= MIN_CORNERS
        if np.count_nonzero(sees) < 2:
            return False
        per_camera, together = count_shared_views(sees[None])
        self.shared_views += per_camera
        self.pair_views += together
        sees &= self._spreads_both_ways(corners_px)
        together = np.where(np.logical_and.outer(sees, sees), together, 0)
        new_view = np.array([bool(sees[c]) and self._is_new_view(c, corners_px[c]) for c in range(len(sees))])
        needed = (together > 0) & np.logical_or.outer(new_view, new_view) & (self._kept_pair_views < MAX_KEPT_PER_PAIR)
        if not needed.any():
            return False
        if self.kept_frames == len(self._corners):
            self._grow()
        row = self.kept_frames
        self._corners[row] = np.where(sees[:, None, None], corners_px, np.nan)
        self._new_view[row] = new_view
        self._kept_pair_views += together
        for camera in np.flatnonzero(sees):
            if (lens := self.lenses[camera]) is not None:
                self._poses[row, camera] = board_pose(self._board, corners_px[camera], lens)
        self.kept_frames += 1
        return True

    def next_lens_job(self) -> LensJob | None:
        """The lens that would gain most from the views kept since it was solved, or None while none is due."""
        due: list[tuple[float, int, NDArray[np.intp]]] = []
        for camera, solved_from in enumerate(self._lens_views):
            rows = np.flatnonzero(np.isfinite(self._corners[:self.kept_frames, camera, :, 0]).any(axis=1))
            if solved_from < ENOUGH_LENS_VIEWS and len(rows) >= max(FIRST_LENS_VIEWS, 1.5 * solved_from):
                due.append((len(rows) / max(1, solved_from), camera, rows))
        if not due:
            return None
        _, camera, rows = max(due, key=lambda entry: entry[0])
        self._lens_views[camera] = len(rows)
        return LensJob(
            camera=camera, rows=rows, views_px=self._corners[rows, camera].copy(),
            board_corners_mm=self._board, image_size=self._image_sizes[camera],
        )

    def use_lens(self, result: LensResult) -> None:
        if result.lens is None:
            return
        camera = result.camera
        self.lenses[camera] = result.lens
        self._poses[result.rows, camera] = result.poses
        kept_meanwhile = np.setdiff1d(np.arange(self.kept_frames), result.rows)
        for row in kept_meanwhile:
            self._poses[row, camera] = board_pose(self._board, self._corners[row, camera], result.lens)

    def place_cameras(self, *, still_corners_px: NDArray[np.float64] | None) -> None:
        """Chain the cameras together through the frames they share, the pairs that share most first.

        The world is the board where it lay still, when two placed cameras saw it there, and otherwise the first placed
        camera. The finished calibration chooses likewise, but goes through the cameras in another order.
        """
        poses = self._poses[:self.kept_frames]
        posed = np.isfinite(poses[:, :, 0, 0])
        together = posed.T.astype(int) @ posed.astype(int)
        np.fill_diagonal(together, 0)
        cameras = len(together)
        placed = np.full((cameras, 4, 4), np.nan)
        linked = np.zeros(cameras, dtype=bool)
        start = int(together.sum(axis=1).argmax())
        placed[start], linked[start] = np.eye(4), True
        while True:
            reachable = np.where(linked[:, None] & ~linked[None, :], together, 0)
            known, new = np.unravel_index(int(reachable.argmax()), reachable.shape)
            if reachable[known, new] < MIN_KEPT_PER_PAIR:
                break
            both = np.flatnonzero(posed[:, known] & posed[:, new])
            placed[new] = average_poses(poses[both, new] @ invert_poses(poses[both, known])) @ placed[known]
            linked[new] = True
        if np.count_nonzero(linked) < 2:
            placed[:] = np.nan
            self.world_to_camera, self.on_ground_plane = placed, False
            return
        self.world_to_camera = placed @ invert_poses(placed[np.flatnonzero(linked)[0]])
        ground = None if still_corners_px is None else self._ground_plane(still_corners_px)
        self.on_ground_plane = ground is not None
        if ground is not None:
            self.world_to_camera = self.world_to_camera @ ground

    def errors_px(self) -> NDArray[np.float64]:
        """(cameras, 2): median and 90th percentile distance of the corners from where this estimate puts them."""
        placed = self.placed
        errors = np.full((len(placed), 2), np.nan)
        rows = self._rows_to_score()
        if np.count_nonzero(placed) < 2 or len(rows) == 0:
            return errors
        corners = np.moveaxis(self._corners[rows], 1, 0).reshape(len(placed), -1, 2)
        points = triangulate(self._directions(corners), self.world_to_camera)
        solved = np.isfinite(points[:, 0])
        for camera in np.flatnonzero(placed):
            seen = solved & np.isfinite(corners[camera, :, 0])
            if not seen.any():
                continue
            pose, lens = self.world_to_camera[camera], self.lenses[camera]
            projected = cv2.projectPoints(
                points[seen].reshape(-1, 1, 3), cv2.Rodrigues(pose[:3, :3])[0], pose[:3, 3],
                lens.to_camera_matrix(), lens.to_dist_coeffs_5(),
            )[0].reshape(-1, 2)
            distance = np.linalg.norm(projected - corners[camera, seen], axis=1)
            errors[camera] = np.median(distance), np.percentile(distance, 90)
        return errors

    def position_estimates(self, camera: int) -> NDArray[np.float64]:
        """(views, 3): where each kept frame alone puts this camera, going by the placed camera it shares most with."""
        others = np.where(self.placed & (np.arange(len(self.placed)) != camera), self._kept_pair_views[camera], -1)
        if not self.placed[camera] or others.max() < 1:
            return np.empty((0, 3))
        other = int(others.argmax())
        poses = self._poses[:self.kept_frames]
        both = np.isfinite(poses[:, camera, 0, 0]) & np.isfinite(poses[:, other, 0, 0])
        world_to_camera = poses[both, camera] @ invert_poses(poses[both, other]) @ self.world_to_camera[other]
        return invert_poses(world_to_camera)[:, :3, 3]

    def _spreads_both_ways(self, corners_px: NDArray[np.float64]) -> NDArray[np.bool_]:
        """Which cameras see more than one line of corners. One line fits any lens, and OpenCV then keeps its first guess."""
        seen = np.isfinite(corners_px[..., 0]).astype(np.float64)
        middle = seen @ self._board[:, :2] / np.maximum(seen.sum(axis=1), 1)[:, None]
        x, y = np.moveaxis(self._board[None, :, :2] - middle[:, None], 2, 0)
        xx, yy, xy = ((seen * product).sum(axis=1) for product in (x * x, y * y, x * y))
        return xx * yy - xy * xy > 1e-6 * (xx + yy) ** 2

    def _is_new_view(self, camera: int, corners_px: NDArray[np.float64]) -> bool:
        earlier = self._corners[:self.kept_frames][self._new_view[:self.kept_frames, camera], camera]
        if len(earlier) == 0:
            return True
        distance = np.linalg.norm(earlier - corners_px, axis=2)
        both = np.isfinite(distance)
        moved = np.where(both, distance, 0.0).sum(axis=1) / np.maximum(both.sum(axis=1), 1)
        moved[~both.any(axis=1)] = np.inf
        return bool(moved.min() > MIN_MOVE * self._diagonal[camera])

    def _rows_to_score(self) -> NDArray[np.intp]:
        rows: list[NDArray[np.intp]] = [np.empty(0, dtype=np.intp)]
        for camera in np.flatnonzero(self.placed):
            seen = np.flatnonzero(np.isfinite(self._poses[:self.kept_frames, camera, 0, 0]))
            rows.append(seen[np.linspace(0, len(seen) - 1, min(len(seen), MAX_SCORED_FRAMES_PER_CAMERA)).astype(int)])
        return np.unique(np.concatenate(rows))

    def _directions(self, corners_px: NDArray[np.float64]) -> NDArray[np.float64]:
        """(cameras, corners, 2) pixels to directions, NaN for cameras that are not placed."""
        directions = np.full(corners_px.shape, np.nan)
        for camera in np.flatnonzero(self.placed):
            directions[camera] = self.lenses[camera].directions(corners_px[camera])
        return directions

    def _ground_plane(self, still_corners_px: NDArray[np.float64]) -> NDArray[np.float64] | None:
        """(4, 4) ground to world, from the corners of the board where it lay still."""
        points = triangulate(self._directions(still_corners_px), self.world_to_camera)
        solved = np.isfinite(points).all(axis=1)
        try:
            rotation, origin = fit_board_pose_kabsch(self._board[solved], points[solved])
        except CharucoGeometryError:
            return None
        off_mm = np.linalg.norm(points[solved] - (self._board[solved] @ rotation.T + origin), axis=1)
        if np.median(off_mm) > MAX_GROUND_ERROR * np.ptp(self._board, axis=0).max():
            return None
        centers = invert_poses(self.world_to_camera[self.placed])[:, :3, 3]
        ground = np.eye(4)
        ground[:3, :3] = orient_up_toward_cameras(rotation, origin, centers)
        ground[:3, 3] = origin
        return ground

    def _grow(self) -> None:
        more = len(self._corners)
        self._corners = np.concatenate([self._corners, np.full((more, *self._corners.shape[1:]), np.nan)])
        self._poses = np.concatenate([self._poses, np.full((more, *self._poses.shape[1:]), np.nan)])
        self._new_view = np.concatenate([self._new_view, np.zeros((more, self._new_view.shape[1]), dtype=bool)])
