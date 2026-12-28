"""Whether cameras that follow a person follow the same one, whatever their calibration says."""

from collections.abc import Sequence

import cv2
import numpy as np
from numpy.typing import NDArray

from freemocap.core.tasks.calibration.shared.camera_model import CameraModel

# Shares of the image diagonal. In recordings, two cameras on the same person stayed below this in at least 93 of 100
# windows of 3 seconds, and two cameras on different people in at most 2.
SAME_PERSON_ERROR = 0.009
AGREEING_ERROR = 0.005
MIN_POINTS = 8


def see_the_same_person(*, cameras: Sequence[CameraModel], pixels: NDArray[np.float64]) -> bool:
    """False if some camera could stand nowhere so that its points would agree with those of another one.

    `pixels` is (cameras, frames, points, 2), NaN where a camera does not see a point.
    """
    rays = [camera.intrinsics.directions(seen.reshape(-1, 2)) for camera, seen in zip(cameras, pixels, strict=True)]
    # Times this, a step in x/z is a share of the image diagonal.
    scales = [camera.intrinsics.fx / float(np.hypot(*camera.image_size)) for camera in cameras]
    seen_by = list(zip(rays, scales, strict=True))
    agreed = [False] * len(seen_by)
    for i in range(len(seen_by)):
        for j in range(i + 1, len(seen_by)):
            if agreed[i] and agreed[j]:
                continue
            if _agree(seen_by[i], seen_by[j]):
                agreed[i] = True
                agreed[j] = True
                if all(agreed):
                    return True
    return all(agreed)


def _agree(ours: tuple[NDArray[np.float64], float], theirs: tuple[NDArray[np.float64], float]) -> bool:
    """Whether the points of two cameras fit some position of the two to each other."""
    (our_rays, our_scale), (their_rays, their_scale) = ours, theirs
    both = np.isfinite(our_rays).all(axis=1) & np.isfinite(their_rays).all(axis=1)
    if both.sum() < MIN_POINTS:
        return False
    our_rays, their_rays = our_rays[both], their_rays[both]
    found, _ = cv2.findEssentialMat(our_rays, their_rays, np.eye(3), method=cv2.USAC_ACCURATE, prob=0.999,
                                    threshold=2 * AGREEING_ERROR / (our_scale + their_scale))
    if found is None:
        return False
    our_points, their_points = (np.column_stack([rays, np.ones(len(rays))]) for rays in (our_rays, their_rays))
    # Where each point has to lie in the other image: on a line.
    their_lines, our_lines = our_points @ found[:3].T, their_points @ found[:3]
    off = np.abs(np.einsum("ni,ni->n", their_points, their_lines))
    return float(np.median(np.concatenate([
        off / np.linalg.norm(their_lines[:, :2], axis=1) * their_scale,
        off / np.linalg.norm(our_lines[:, :2], axis=1) * our_scale,
    ]))) <= SAME_PERSON_ERROR
