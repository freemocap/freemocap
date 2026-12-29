"""Where the cameras see the board at this moment, so that one click is enough to set the ground plane with it."""

import time
from collections import deque
from collections.abc import Callable, Mapping

import numpy as np
from skellycam.core.types.type_overloads import CameraIdString
from skellytracker.core.data_primitives.observation import Observation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.tasks.calibration.live_capture.still_board import StillBoard
from freemocap.core.tasks.calibration.shared.board_on_ground import BoardOnGround
from freemocap.core.tasks.calibration.shared.shared_views import MIN_CORNERS
from freemocap.core.tracking.tracker_factory import CHARUCO_STAGE_NAME

NOW_S = 1.0


class BoardNow:
    def __init__(self, *, clock: Callable[[], float] = time.perf_counter) -> None:
        self._clock = clock
        self._frames: deque[tuple[float, int, dict[CameraIdString, Observation]]] = deque()

    def clear(self) -> None:
        self._frames.clear()

    def _forget_the_past(self) -> None:
        while self._frames and self._clock() - self._frames[0][0] > NOW_S:
            self._frames.popleft()

    def add_frame(self, *, frame_number: int, observations: Mapping[CameraIdString, Observation | None]) -> None:
        """Only keeps what is there anyway. The work waits for the click."""
        self._forget_the_past()
        self._frames.append((self._clock(), frame_number, {
            camera_id: observation for camera_id, observation in observations.items() if observation is not None}))

    def on_ground(self, *, board: CharucoBoardDefinition) -> BoardOnGround:
        """The mean since the board has been lying still, over a second at most. In a hand it is the last frame alone."""
        self._forget_the_past()
        camera_ids = tuple(dict.fromkeys(camera_id for _, _, seen in self._frames for camera_id in seen))
        still = StillBoard(board_corners_mm=board.corner_positions_board_frame, square_length_mm=board.square_length_mm)
        for _, frame_number, seen in self._frames:
            corners_px = np.full((len(camera_ids), board.n_corners, 2), np.nan)
            for index, camera_id in enumerate(camera_ids):
                stage = seen[camera_id].stages.get(CHARUCO_STAGE_NAME) if camera_id in seen else None
                if stage is not None and stage.keypoints is not None and stage.keypoints.names == board.all_point_names:
                    corners_px[index] = stage.keypoints.xyz[:board.n_corners, :2]
            # One frame in which the board was missed does not end the time it has been lying there.
            if np.count_nonzero(np.isfinite(corners_px[..., 0]).sum(axis=1) >= MIN_CORNERS) >= 2:
                still.add_frame(frame_number=frame_number, corners_px=corners_px)
        if (corners_px := still.current_corners_px) is None:
            raise ValueError("Fewer than two cameras see the board.")
        return BoardOnGround.from_pixels(board=board, corners_px=dict(zip(camera_ids, corners_px)))
