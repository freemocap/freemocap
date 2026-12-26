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
    # What a step in x/z is as a share of the image diagonal.
    scales = [camera.intrinsics.fx / float(np.hypot(*camera.image_size)) for camera in cameras]

    def agree(first: int, second: int) -> bool:
        both = np.isfinite(rays[first]).all(axis=1) & np.isfinite(rays[second]).all(axis=1)
        if both.sum() < MIN_POINTS:
            return False
        ours, theirs = rays[first][both], rays[second][both]
        found, _ = cv2.findEssentialMat(ours, theirs, np.eye(3), method=cv2.USAC_ACCURATE, prob=0.999,
                                        threshold=2 * AGREEING_ERROR / (scales[first] + scales[second]))
        if found is None:
            return False
        ours, theirs = (np.column_stack([seen, np.ones(len(seen))]) for seen in (ours, theirs))
        # Where each point has to lie in the other image: on a line.
        their_lines, our_lines = ours @ found[:3].T, theirs @ found[:3]
        off = np.abs(np.einsum("ni,ni->n", theirs, their_lines))
        return float(np.median(np.concatenate([
            off / np.linalg.norm(their_lines[:, :2], axis=1) * scales[second],
            off / np.linalg.norm(our_lines[:, :2], axis=1) * scales[first],
        ]))) <= SAME_PERSON_ERROR

    count = len(cameras)
    return all(any(agree(camera, other) for other in range(count) if other != camera) for camera in range(count))
