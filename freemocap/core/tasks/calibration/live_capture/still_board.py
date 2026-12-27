"""The longest time the board lies still during a recording, which is what the ground plane is taken from.

The finished calibration looks for it in 3D (groundplane_math.find_stable_window). During the recording it has to be found
in pixels: the board usually lies still at the very start, before any camera has a lens or a place.
"""

import numpy as np
from numpy.typing import NDArray

from freemocap.core.tasks.calibration.shared.shared_views import MIN_CORNERS
from freemocap.core.tasks.calibration.shared.groundplane_math import MIN_STILL_FRAMES, STILL_MM_PER_FRAME


class StillBoard:
    def __init__(self, *, board_corners_mm: NDArray[np.float64], square_length_mm: float) -> None:
        self._square_length_mm = square_length_mm
        between = np.linalg.norm(board_corners_mm[:, None] - board_corners_mm[None], axis=2)
        self._neighbours = np.argwhere(np.triu(np.isclose(between, square_length_mm)))
        self.still_frames = 0
        self.longest_still_frames = 0
        self._previous: tuple[int, NDArray[np.float64]] | None = None
        self._sum: NDArray[np.float64] | None = None
        self._count: NDArray[np.int64] | None = None
        self._longest: NDArray[np.float64] | None = None

    @property
    def longest_still_corners_px(self) -> NDArray[np.float64] | None:
        """(cameras, corners, 2) mean over the longest still time, or None while no time was long enough."""
        return self._longest if self.longest_still_frames >= MIN_STILL_FRAMES else None

    @property
    def current_corners_px(self) -> NDArray[np.float64] | None:
        """(cameras, corners, 2) mean since the board last moved, or None before two cameras have seen it."""
        return None if self._sum is None else np.where(self._count > 0, self._sum / np.maximum(self._count, 1), np.nan)

    def add_frame(self, *, frame_number: int, corners_px: NDArray[np.float64]) -> None:
        sees = np.isfinite(corners_px[..., 0]).sum(axis=1) >= MIN_CORNERS
        seen = np.where(sees[:, None, None], corners_px, np.nan)
        if np.count_nonzero(sees) < 2:
            self._previous, self.still_frames = None, 0
            return
        if self._previous is None or self._moved_mm_per_frame(frame_number, seen) >= STILL_MM_PER_FRAME:
            self.still_frames = 1
            self._sum, self._count = np.zeros_like(seen), np.zeros(seen.shape, dtype=np.int64)
        else:
            self.still_frames += frame_number - self._previous[0]
        self._previous = frame_number, seen
        self._sum += np.nan_to_num(seen)
        self._count += np.isfinite(seen)
        if self.still_frames > self.longest_still_frames:
            self.longest_still_frames = self.still_frames
            if self.still_frames >= MIN_STILL_FRAMES:
                self._longest = self.current_corners_px

    def _moved_mm_per_frame(self, frame_number: int, corners_px: NDArray[np.float64]) -> float:
        """Median over every corner of every camera, with pixels turned into mm by how large the squares look there."""
        previous_number, previous = self._previous
        moved_mm = []
        for now, before in zip(corners_px, previous):
            squares_px = np.linalg.norm(now[self._neighbours[:, 0]] - now[self._neighbours[:, 1]], axis=1)
            moved_px = np.linalg.norm(now - before, axis=1)
            moved_px = moved_px[np.isfinite(moved_px)]
            if len(moved_px) >= MIN_CORNERS and np.isfinite(squares_px).any():
                moved_mm.append(moved_px * self._square_length_mm / np.nanmedian(squares_px))
        if not moved_mm:
            return float("inf")
        return float(np.median(np.concatenate(moved_mm))) / (frame_number - previous_number)
