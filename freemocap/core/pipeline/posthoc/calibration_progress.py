"""A calibration job as its three steps, with what there is to see of each while it runs."""

from dataclasses import dataclass, field
from enum import StrEnum
from time import perf_counter

from skellycam.core.types.type_overloads import CameraIdString  # noqa: TC002 -- beartype resolves it at runtime

from freemocap.core.pipeline.posthoc.pipeline_phases import AggregatorPhase, CalibrationStage
from freemocap.core.pipeline.posthoc.progress_messages import (
    ItemProgressSnapshot,
    MeasureSnapshot,
    OperationProgressSnapshot,
)


class CalibrationStep(StrEnum):
    DETECT_POINTS = "detect_points"
    CALIBRATE_CAMERAS = "calibrate_cameras"
    SAVE_RESULTS = "save_results"


LABELS = {
    CalibrationStep.DETECT_POINTS: "Detect points in camera videos",
    CalibrationStep.CALIBRATE_CAMERAS: "Calibrate cameras",
    CalibrationStep.SAVE_RESULTS: "Save results",
}
STEP_OF_STAGE = {
    str(CalibrationStage.VALIDATING_OBSERVATIONS): CalibrationStep.CALIBRATE_CAMERAS,
    str(CalibrationStage.RUNNING_SOLVER): CalibrationStep.CALIBRATE_CAMERAS,
    str(CalibrationStage.SAVING_CALIBRATION): CalibrationStep.SAVE_RESULTS,
}


@dataclass
class CalibrationProgress:
    frames_per_camera: int = 0
    """0 until the videos are open."""
    frames_done: dict[CameraIdString, int] = field(default_factory=dict)
    reprojection_errors_px: list[float] = field(default_factory=list)
    current: CalibrationStep = CalibrationStep.DETECT_POINTS
    _started: dict[CalibrationStep, float] = field(default_factory=dict)
    _took_s: dict[CalibrationStep, float] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self._started[self.current] = perf_counter()

    def enter(self, stage: str) -> None:
        step = STEP_OF_STAGE[stage]
        if step == self.current:
            return
        now = perf_counter()
        self._took_s[self.current] = now - self._started[self.current]
        self.current = step
        self._started[step] = now

    def operations(self, phase: str = AggregatorPhase.COLLECTING_CAMERA_OUTPUT) -> tuple[OperationProgressSnapshot, ...]:
        """Every message has all of it, so a window that connects late or misses one loses nothing."""
        return tuple(self._operation(step, phase) for step in CalibrationStep)

    def _operation(self, step: CalibrationStep, phase: str) -> OperationProgressSnapshot:
        order = list(CalibrationStep)
        is_over = phase == AggregatorPhase.COMPLETE or order.index(step) < order.index(self.current)
        if is_over:
            status = "complete"
        elif step != self.current:
            status = "waiting"
        else:
            status = "failed" if phase == AggregatorPhase.FAILED else "running"
        # Before the videos are open the clock would say 0 over and over.
        is_measured = step in self._started and self.frames_per_camera > 0
        elapsed_s = self._took_s.get(step, perf_counter() - self._started[step] if is_measured else None)

        completed = total = None
        items: tuple[ItemProgressSnapshot, ...] = ()
        measure = None
        if step == CalibrationStep.DETECT_POINTS and self.frames_per_camera:
            completed, total = sum(self.frames_done.values()), self.frames_per_camera * len(self.frames_done)
            items = tuple(ItemProgressSnapshot(label=camera_id, completed=done, total=self.frames_per_camera, unit="frames")
                          for camera_id, done in self.frames_done.items())
        if step == CalibrationStep.CALIBRATE_CAMERAS and self.reprojection_errors_px:
            measure = MeasureSnapshot(label="Reprojection error", unit="px", values=tuple(self.reprojection_errors_px))
        return OperationProgressSnapshot(
            operation_id=step.value, label=LABELS[step], status=status,
            progress_fraction=1.0 if status == "complete" else completed / total if total else None,
            completed=completed, total=total, unit="frames" if total else None, items=items, measure=measure,
            elapsed_seconds=elapsed_s,
        )
