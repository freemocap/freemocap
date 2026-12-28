"""What every frame message says about the calibration being recorded. Complete in each message, so a client that joins or
reloads halfway needs nothing it missed."""

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class CornerTraceImage:
    """A bitmap of where in the image corners have been seen: one bit per cell, rows first, highest bit first."""

    cell_px: int
    columns: int
    rows: int
    bits: bytes


@dataclass(frozen=True, slots=True)
class CapturedCamera:
    id: str
    sees_board: bool
    shared_views: int
    """Frames in which another camera saw the board too."""
    placed: bool
    trace: CornerTraceImage
    position_estimates: bytes
    """Little-endian float32 x, y, z in mm, one per frame kept for the estimate, in the frame of `FrameMessage.cameras`."""
    median_error_px: float | None = None
    p90_error_px: float | None = None


@dataclass(frozen=True, slots=True)
class CameraPairViews:
    camera_ids: tuple[str, str]
    shared_views: int


@dataclass(frozen=True, slots=True)
class CapturedGroundPlane:
    still_frames: int
    longest_still_frames: int
    needed_frames: int
    applied: bool
    """The cameras are already drawn standing on it."""
    set_by_user: bool = False
    """The user said where the board lay on the ground, so it no longer has to lie still for that."""


@dataclass(frozen=True, slots=True)
class CapturedBoard:
    squares_x: int
    squares_y: int
    square_length_mm: float
    seen: bool
    """A camera has seen this board since the recording started, so its size is no guess."""


@dataclass(frozen=True, slots=True)
class CalibrationCaptureStatus:
    board: CapturedBoard
    cameras: tuple[CapturedCamera, ...]
    pairs: tuple[CameraPairViews, ...]
    ground_plane: CapturedGroundPlane | None = None
    """None when the calibration is not to be aligned to the board, and the user has not set a ground plane either."""
    problem: str | None = None
    """Why the camera estimate stopped. The recording and the finished calibration do not depend on it."""
