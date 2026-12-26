"""Shared views: frames in which cameras saw the board together. They are what ties the cameras to each other."""

import numpy as np
from numpy.typing import NDArray

# A camera sees the board when it finds this many corners: what cv2.solvePnP and the solver need for a board pose.
MIN_CORNERS = 6


def count_shared_views(sees_board: NDArray[np.bool_]) -> tuple[NDArray[np.int64], NDArray[np.int64]]:
    """From (frames, cameras): the frames each camera shares with any other, and (cameras, cameras) those of each pair."""
    sees = sees_board.astype(np.int64)
    per_camera = sees[sees.sum(axis=1) >= 2].sum(axis=0)
    per_pair = sees.T @ sees
    np.fill_diagonal(per_pair, 0)
    return per_camera, per_pair
