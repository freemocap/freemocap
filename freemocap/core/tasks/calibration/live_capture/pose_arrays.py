"""Rigid 4x4 poses and triangulation on whole arrays, for code that runs between two camera frames."""

import cv2
import numpy as np
from numpy.typing import NDArray
from scipy.cluster.hierarchy import fcluster, linkage
from scipy.spatial.transform import Rotation


def invert_poses(poses: NDArray[np.float64]) -> NDArray[np.float64]:
    """The inverse of every (..., 4, 4) pose."""
    inverse = np.zeros_like(poses)
    rotation = np.swapaxes(poses[..., :3, :3], -1, -2)
    inverse[..., :3, :3] = rotation
    inverse[..., :3, 3] = -(rotation @ poses[..., :3, 3:4])[..., 0]
    inverse[..., 3, 3] = 1.0
    return inverse


def average_poses(poses: NDArray[np.float64]) -> NDArray[np.float64]:
    """The (4, 4) average of (N, 4, 4) poses without their outliers: transform_math.robust_average_transforms on an array.

    Turns are averaged as differences from the one in the middle of all. Whole turns of nearly 180 degrees, as between
    cameras that face each other, jump between two opposite vectors.
    """
    flat = poses[:, :3, :3].reshape(len(poses), 9)
    middle = poses[np.median(flat @ flat.T, axis=1).argmax(), :3, :3]
    turns, shifts = Rotation.from_matrix(middle.T @ poses[:, :3, :3]).as_rotvec(), poses[:, :3, 3]
    kept = np.ones(len(poses), dtype=bool)
    if len(poses) > 3:
        features = np.hstack([turns, shifts])
        spread = features.std(axis=0)
        spread[spread == 0] = 1.0
        clusters = fcluster(linkage(features / spread, method="ward"), t=max(len(poses) // 10, 3), criterion="maxclust")
        kept = clusters == np.bincount(clusters).argmax()
    current = _mean_pose(middle, turns[kept], shifts[kept])
    for threshold in (0.5, 0.3, 0.15, 0.1):
        refined = current
        for _ in range(3):
            distance = np.abs(poses[:, :3, :3] - refined[:3, :3]).max(axis=(1, 2))
            kept = distance < threshold
            if not kept.any():
                kept = np.zeros(len(poses), dtype=bool)
                kept[np.argsort(distance)[:max(len(poses) // 2, 3)]] = True
            updated = _mean_pose(middle, turns[kept], shifts[kept])
            step = np.abs(updated - refined).max()
            refined = updated
            if step < 0.001:
                break
        if np.abs(refined - current).max() > 10.0:
            break
        current = refined
    return current


def _mean_pose(
    middle: NDArray[np.float64], turns: NDArray[np.float64], shifts: NDArray[np.float64],
) -> NDArray[np.float64]:
    mean = np.eye(4)
    mean[:3, :3] = middle @ cv2.Rodrigues(turns.mean(axis=0))[0]
    mean[:3, 3] = shifts.mean(axis=0)
    return mean


def triangulate(directions: NDArray[np.float64], world_to_camera: NDArray[np.float64]) -> NDArray[np.float64]:
    """(cameras, points, 2) directions x/z, y/z to (points, 3). NaN where fewer than two cameras have a direction.

    Points are solved together by which cameras saw them, so there is no Python loop over points.
    """
    points = np.full((directions.shape[1], 3), np.nan)
    seen = np.isfinite(directions[..., 0])
    pattern = (seen * (1 << np.arange(len(directions)))[:, None]).sum(axis=0)
    for code in np.unique(pattern):
        cameras = np.flatnonzero((int(code) >> np.arange(len(directions))) & 1)
        if len(cameras) < 2:
            continue
        same = np.flatnonzero(pattern == code)
        views = np.moveaxis(directions[cameras][:, same], 0, 1)
        poses = world_to_camera[cameras, :3]
        equations = np.empty((len(same), 2 * len(cameras), 4))
        equations[:, 0::2] = views[..., :1] * poses[None, :, 2] - poses[None, :, 0]
        equations[:, 1::2] = views[..., 1:] * poses[None, :, 2] - poses[None, :, 1]
        _, vectors = np.linalg.eigh(np.swapaxes(equations, 1, 2) @ equations)
        points[same] = vectors[:, :3, 0] / vectors[:, 3:, 0]
    return points
