"""Typed inputs and diagnostics for camera assignment fitness."""

from dataclasses import dataclass
from enum import StrEnum

import numpy as np
from numpy.typing import NDArray
from pydantic import BaseModel, ConfigDict, Field
from tabulate import tabulate

from freemocap.core.tasks.calibration.shared.camera_model import CameraModel


class MatchingFailurePolicy(StrEnum):
    CONTINUE = "continue"
    STOP = "stop"


class CameraMatchingConfig(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    automatically_match: bool = True
    failure_policy: MatchingFailurePolicy = MatchingFailurePolicy.CONTINUE
    minimum_point_visibility: float = Field(default=0.5, gt=0.0, le=1.0)
    minimum_frames: int = Field(default=6, ge=2)
    minimum_points_per_frame: int = Field(default=6, ge=2)
    # Assignment-disambiguation gates tuned for human-pose reprojection noise rather than
    # ChArUco calibration precision. Errors are normalized to a 1000-pixel image diagonal
    # (~14.7 px median, ~36.7 px p90 at 1280x720).
    minimum_valid_fraction: float = Field(default=0.8, gt=0.0, le=1.0)
    minimum_ray_angle_degrees: float = Field(default=1.0, gt=0.0, lt=90.0)
    maximum_median_error: float = Field(default=10.0, gt=0.0)
    maximum_p90_error: float = Field(default=25.0, gt=0.0)
    maximum_search_nodes: int = Field(default=250_000, ge=1)
    minimum_score_gap: float = Field(default=0.05, gt=0.0, le=1.0)

    def __str__(self) -> str:
        return tabulate(
            [(name.replace("_", " "), f"{value:.3f}" if isinstance(value, float) else str(value)) for name, value in self],
            tablefmt="plain", disable_numparse=True,
        )


class GeometryFitnessStatus(StrEnum):
    ACCEPTABLE = "acceptable"
    POOR = "poor"
    INSUFFICIENT = "insufficient"


@dataclass(frozen=True, slots=True)
class GeometryFitnessRequest:
    """Qualified, instance-associated pixels ordered to match existing camera models.

    Pixels have shape (cameras, frames, points, xy), in calibration image coordinates.
    NaN pairs represent absent or rejected detections. Input adaptation must establish
    cross-view point identity and detector validity before constructing this request.
    """

    cameras: tuple[CameraModel, ...]
    pixels: NDArray[np.float64]
    config: CameraMatchingConfig

    def __post_init__(self) -> None:
        if len(self.cameras) < 2 or len({camera.id for camera in self.cameras}) != len(self.cameras):
            raise ValueError("Fitness requires at least two distinct calibrated cameras")
        if self.pixels.ndim != 4 or self.pixels.shape[0] != len(self.cameras) or self.pixels.shape[-1] != 2:
            raise ValueError("Fitness pixels must have shape (cameras, frames, points, 2)")
        if np.isinf(self.pixels).any():
            raise ValueError("Fitness pixels must be finite or absent (NaN)")
        if np.any(np.isnan(self.pixels).any(axis=-1) != np.isnan(self.pixels).all(axis=-1)):
            raise ValueError("An absent observation requires both pixel coordinates to be NaN")
        if any(min(camera.image_size) <= 0 for camera in self.cameras):
            raise ValueError("Fitness requires positive calibration image dimensions")


@dataclass(frozen=True, slots=True)
class CameraFitness:
    camera_id: str
    observed_points: int
    qualifying_frames: int
    valid_fraction: float
    median_error: float
    p90_error: float

    def failed_gates(self, *, config: CameraMatchingConfig) -> tuple[str, ...]:
        failures: list[str] = []
        if not (self.valid_fraction >= config.minimum_valid_fraction):
            failures.append("valid")
        if not (self.median_error <= config.maximum_median_error):
            failures.append("median")
        if not (self.p90_error <= config.maximum_p90_error):
            failures.append("p90")
        return tuple(failures)


def _format_error(normalized: float, *, diagonal: float | None) -> str:
    if not np.isfinite(normalized):
        return "inf" if np.isinf(normalized) else "nan"
    if diagonal is None:
        return f"{normalized:.3f}"
    raw_px = normalized * diagonal / 1000.0
    return f"{normalized:.2f} ({raw_px:.1f} px)"


@dataclass(frozen=True, slots=True)
class GeometryFitness:
    status: GeometryFitnessStatus
    cameras: tuple[CameraFitness, ...]
    mean_cost: float | None = None

    def format(
        self,
        *,
        config: CameraMatchingConfig | None = None,
        image_sizes: dict[str, tuple[int, int]] | None = None,
    ) -> str:
        if config is None and image_sizes is None:
            summary = f"Geometry fitness: {self.status}"
            if self.mean_cost is not None:
                summary += f", mean cost {self.mean_cost:.3f}"
            if not self.cameras:
                return summary
            table = tabulate(
                [(camera.camera_id, camera.observed_points, camera.qualifying_frames,
                  camera.valid_fraction, camera.median_error, camera.p90_error) for camera in self.cameras],
                headers=("Camera", "Observed points", "Qualifying frames", "Valid fraction", "Median error", "p90 error"),
                tablefmt="simple", floatfmt=".3f",
                disable_numparse=[0],  # A camera id can read as a number: 3e59.
            )
            return f"{summary}\nErrors in pixels at a 1000-pixel image diagonal\n\n{table}"

        summary = f"Fitness: {self.status}"
        if self.mean_cost is not None:
            summary += f" (cost {self.mean_cost:.3f}; 0=perfect, 1=worst)"
        if not self.cameras:
            return summary

        diagonals = (
            {camera_id: float(np.hypot(*size)) for camera_id, size in image_sizes.items()}
            if image_sizes is not None else {}
        )
        valid_header = f"Valid (>={config.minimum_valid_fraction:.0%})" if config is not None else "Valid"
        median_header = f"Median (<={config.maximum_median_error:.1f})" if config is not None else "Median"
        p90_header = f"p90 (<={config.maximum_p90_error:.1f})" if config is not None else "p90"
        headers: list[str] = ["Camera", "Frames", "Points", valid_header, median_header, p90_header]
        if config is not None:
            headers.append("Check")

        rows = []
        for camera in self.cameras:
            diagonal = diagonals.get(camera.camera_id)
            row = [
                camera.camera_id,
                camera.qualifying_frames,
                camera.observed_points,
                f"{camera.valid_fraction * 100:.1f}%",
                _format_error(camera.median_error, diagonal=diagonal),
                _format_error(camera.p90_error, diagonal=diagonal),
            ]
            if config is not None:
                failed = camera.failed_gates(config=config)
                row.append("ok" if not failed else f"FAIL: {', '.join(failed)}")
            rows.append(row)

        units = (
            "Errors: normalized px at 1000-px diagonal (raw px in parentheses)"
            if diagonals else "Errors: normalized px at 1000-px diagonal"
        )
        table = tabulate(rows, headers=headers, tablefmt="simple", disable_numparse=True)
        return f"{summary}\n{units}\n\n{table}"

    def __str__(self) -> str:
        return self.format()


@dataclass(frozen=True, slots=True)
class PairAssignmentCosts:
    """Candidate-independent supported edges, each with a camera-by-camera cost matrix."""

    source_count: int
    camera_count: int
    edges: tuple[tuple[int, int], ...]
    costs: NDArray[np.float64]

    def __post_init__(self) -> None:
        if self.source_count < 2 or self.camera_count < self.source_count:
            raise ValueError("Assignment requires at least two sources and enough cameras")
        if self.costs.shape != (len(self.edges), self.camera_count, self.camera_count):
            raise ValueError("Pair cost shape does not match edges and camera count")
        if not self.edges or len(set(self.edges)) != len(self.edges):
            raise ValueError("Assignment requires unique supported source pairs")
        if any(not 0 <= i < j < self.source_count for i, j in self.edges):
            raise ValueError("Source pair indexes must be ordered and within the source set")
        if np.isnan(self.costs).any() or (self.costs < 0).any():
            raise ValueError("Pair costs must be nonnegative; infinity denotes incompatibility")
        reached = {0}
        while True:
            expanded = reached | {node for edge in self.edges if reached.intersection(edge) for node in edge}
            if expanded == reached:
                break
            reached = expanded
        if len(reached) != self.source_count:
            raise ValueError("Disconnected evidence cannot resolve a complete camera assignment")


@dataclass(frozen=True, slots=True)
class ScoredAssignment:
    camera_indices: tuple[int, ...]
    mean_cost: float


@dataclass(frozen=True, slots=True)
class AssignmentSearchResult:
    best: ScoredAssignment | None
    runner_up: ScoredAssignment | None
    complete: bool
    expanded_nodes: int


class CameraMatchingStatus(StrEnum):
    INITIAL_ACCEPTED = "initial_accepted"
    MATCHED = "matched"
    DISABLED = "disabled"
    INSUFFICIENT = "insufficient"
    AMBIGUOUS = "ambiguous"
    POOR = "poor"
    SEARCH_LIMIT = "search_limit"


@dataclass(frozen=True, slots=True)
class CameraMatchingRequest:
    """Bounded, associated samples; alternating frames are held out from search.

    Source image sizes use (width, height). Pixels already pass detector validity
    and cross-view instance association checks. No filename parsing occurs here.
    """

    source_ids: tuple[str, ...]
    image_sizes: tuple[tuple[int, int], ...]
    cameras: tuple[CameraModel, ...]
    pixels: NDArray[np.float64]
    initial_assignment: tuple[int, ...] | None
    config: CameraMatchingConfig

    def __post_init__(self) -> None:
        if len(self.source_ids) < 2 or len(set(self.source_ids)) != len(self.source_ids):
            raise ValueError("Matching requires at least two uniquely labeled sources")
        if len(self.image_sizes) != len(self.source_ids) or any(min(size) <= 0 for size in self.image_sizes):
            raise ValueError("Each source requires positive image dimensions")
        if len(self.cameras) < len(self.source_ids) or len({camera.id for camera in self.cameras}) != len(self.cameras):
            raise ValueError("Matching requires enough uniquely identified calibration cameras")
        if self.pixels.ndim != 4 or self.pixels.shape[0] != len(self.source_ids) or self.pixels.shape[-1] != 2:
            raise ValueError("Matching pixels require shape (sources, frames, points, 2)")
        if np.isinf(self.pixels).any() or np.any(np.isnan(self.pixels).any(axis=-1) != np.isnan(self.pixels).all(axis=-1)):
            raise ValueError("Matching pixels require finite xy pairs or absent NaN pairs")
        if self.initial_assignment is not None:
            if (len(self.initial_assignment) != len(self.source_ids)
                    or len(set(self.initial_assignment)) != len(self.source_ids)
                    or any(not 0 <= index < len(self.cameras) for index in self.initial_assignment)):
                raise ValueError("Initial assignment must map every source to a distinct existing camera")

    def fitness_request(self, *, assignment: tuple[int, ...], validation: bool) -> GeometryFitnessRequest:
        return GeometryFitnessRequest(
            cameras=tuple(self.cameras[index] for index in assignment),
            pixels=self.pixels[:, int(validation)::2],
            config=self.config,
        )

    def compatible(self, *, source: int, camera: int) -> bool:
        return self.image_sizes[source] == self.cameras[camera].image_size


@dataclass(frozen=True, slots=True)
class CameraMatchingResult:
    """Selected assignment can remain provisional; status determines verified fitness."""

    status: CameraMatchingStatus
    assignment: tuple[int, ...] | None
    fitness: GeometryFitness | None
    search: AssignmentSearchResult | None


def _status_reason(
    *,
    result: CameraMatchingResult,
    source_count: int,
    camera_count: int,
    config: CameraMatchingConfig,
) -> str:
    if result.status is CameraMatchingStatus.INITIAL_ACCEPTED:
        return "existing binding passed geometry check; no search needed"
    if result.status is CameraMatchingStatus.MATCHED:
        return "found unique assignment passing all camera gates"
    if result.status is CameraMatchingStatus.DISABLED:
        return "automatic matching is turned off"
    if result.status is CameraMatchingStatus.INSUFFICIENT:
        return f"need >= {config.minimum_frames} frames with >= {config.minimum_points_per_frame} shared pts/frame"
    if result.status is CameraMatchingStatus.AMBIGUOUS:
        return f"best and runner-up assignments are closer than min gap {config.minimum_score_gap:.2f}"
    if result.status is CameraMatchingStatus.SEARCH_LIMIT:
        return f"reached {config.maximum_search_nodes} search node limit"
    if camera_count < source_count:
        return f"calibration has {camera_count} cameras for {source_count} live sources"
    if result.fitness is not None and result.fitness.cameras:
        failing = [camera.camera_id for camera in result.fitness.cameras if camera.failed_gates(config=config)]
        if failing:
            listed = ", ".join(failing[:4]) + (f", +{len(failing) - 4} more" if len(failing) > 4 else "")
            return f"{len(failing)}/{len(result.fitness.cameras)} cameras failed gates: {listed}"
    return "no assignment met geometry gates"


def _format_pairs(
    *,
    source_ids: tuple[str, ...],
    cameras: tuple[CameraModel, ...],
    assignment: tuple[int, ...] | None,
) -> list[str]:
    prefix = "Live -> calibration: "
    if assignment is None:
        return [f"{prefix}none"]
    items = [
        f"{source} -> {cameras[index].id}"
        for source, index in zip(source_ids, assignment, strict=True)
    ]
    single_line = f"{prefix}{', '.join(items)}"
    if len(single_line) <= 120:
        return [single_line]
    indent = " " * len(prefix)
    lines: list[str] = []
    current = prefix
    for index, item in enumerate(items):
        suffix = "," if index + 1 < len(items) else ""
        piece = f"{item}{suffix}"
        if current not in (prefix, indent) and len(current) + 1 + len(piece) > 120:
            lines.append(current)
            current = f"{indent}{piece}"
        else:
            current = f"{current}{piece}" if current in (prefix, indent) else f"{current} {piece}"
    lines.append(current)
    return lines


def format_matching_result(
    *,
    result: CameraMatchingResult,
    source_ids: tuple[str, ...],
    cameras: tuple[CameraModel, ...],
    config: CameraMatchingConfig,
) -> str:
    reason = _status_reason(
        result=result, source_count=len(source_ids), camera_count=len(cameras), config=config,
    )
    lines = [
        f"Camera matching result: {result.status} ({reason})",
        *_format_pairs(source_ids=source_ids, cameras=cameras, assignment=result.assignment),
    ]
    if result.search is not None:
        search = result.search
        if search.best is not None and search.runner_up is not None:
            gap = search.runner_up.mean_cost - search.best.mean_cost
            lines.append(
                f"Search: best cost {search.best.mean_cost:.3f} vs runner-up {search.runner_up.mean_cost:.3f} "
                f"(gap {gap:.3f}, min {config.minimum_score_gap:.3f}; {search.expanded_nodes} nodes)"
            )
        elif search.best is not None:
            lines.append(f"Search: best cost {search.best.mean_cost:.3f} (no runner-up; {search.expanded_nodes} nodes)")
        else:
            lines.append(f"Search: no compatible assignment ({search.expanded_nodes} nodes)")
    if result.fitness is not None:
        image_sizes = {camera.id: camera.image_size for camera in cameras}
        lines.append("")
        lines.append(result.fitness.format(config=config, image_sizes=image_sizes))
    lines.append("")
    lines.append(
        f"Settings: policy={config.failure_policy}, visibility>={config.minimum_point_visibility:.2f}, "
        f"frames>={config.minimum_frames}, pts/frame>={config.minimum_points_per_frame}, "
        f"ray>={config.minimum_ray_angle_degrees:.1f} deg"
    )
    return "\n".join(lines)
