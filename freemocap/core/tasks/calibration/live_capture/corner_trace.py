"""Where in one camera's image board corners have been seen, small enough to send with every frame."""

import numpy as np
from numpy.typing import NDArray

from freemocap.core.tasks.calibration.live_capture.capture_status import CornerTraceImage

CELLS_ALONG_THE_LONG_SIDE = 320


class CornerTrace:
    def __init__(self, *, image_size: tuple[int, int]) -> None:
        self._cell_px = max(1, -(-max(image_size) // CELLS_ALONG_THE_LONG_SIDE))
        columns, rows = (-(-side // self._cell_px) for side in image_size)
        self._seen = np.zeros((rows, columns), dtype=bool)
        self._image: CornerTraceImage | None = None

    def add(self, corners_px: NDArray[np.float64]) -> None:
        inside = np.isfinite(corners_px).all(axis=1) & (corners_px >= 0).all(axis=1)
        columns, rows = (corners_px[inside] // self._cell_px).astype(int).T
        inside = (rows < self._seen.shape[0]) & (columns < self._seen.shape[1])
        rows, columns = rows[inside], columns[inside]
        if not self._seen[rows, columns].all():
            self._seen[rows, columns] = True
            self._image = None

    def image(self) -> CornerTraceImage:
        if self._image is None:
            rows, columns = self._seen.shape
            self._image = CornerTraceImage(
                cell_px=self._cell_px, columns=columns, rows=rows, bits=np.packbits(self._seen).tobytes(),
            )
        return self._image
