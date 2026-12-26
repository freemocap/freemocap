"""What every frame message says about how well the loaded calibration fits what the cameras see."""

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class CameraNudge:
    """The turn that brings a camera back to where the calibration has it, seen from behind the camera."""

    camera_id: str
    right_degrees: float
    up_degrees: float
    clockwise_degrees: float
    reprojection_error_px: float
    """What the median error of all cameras would be after it."""


@dataclass(frozen=True, slots=True)
class CalibrationCheck:
    reprojection_error_px: float
    """Median over the last seconds, on the board or on the person that the cameras saw together."""
    is_high: bool
    checked_camera_ids: tuple[str, ...]
    """The cameras seen to fit since the calibration was loaded, or since its error was last high. Never one of only two."""
    nudges: tuple[CameraNudge, ...]
    """While the error is high: the cameras of which a single turn would explain it, the likeliest first."""
