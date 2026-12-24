"""Run a SkellyTracker pipeline in the place of the legacy `Tracker`.

The observations have the layout and the point names of the legacy preset, so mappings, streaming and saved
recordings are the same for both engines.
"""
import logging
from collections.abc import Callable
from concurrent.futures import CancelledError
from types import SimpleNamespace
from typing import Any, Literal

import numpy as np
from numpy.typing import NDArray
from pydantic import BaseModel, ConfigDict, Field
from skellytracker.core import TrackerConfig
from skellytracker.core.data_primitives.observation import Observation
from skellytracker.core.io.pipeline_observations import stages_from_result

from freemocap.core.tracking.execution_providers import ModelProviderStatus
from freemocap.core.tracking.provider_stops import allowed_message, can_check_again, instead_message, provider_row, stop_message, stopped_before

logger = logging.getLogger(__name__)

PipelineName = Literal["standard", "high_res", "mediapipe", "hands", "experimental"]

# The pipeline of SkellyTracker, and the legacy preset that has the same points.
PIPELINES: dict[str, tuple[str, str]] = {
    "standard": ("yolox-rtmw-wholebody@skellytracker", "rtmpose"),
    "high_res": ("yolox-rtmw-wholebody-high-res@skellytracker", "rtmpose"),
    "mediapipe": ("mediapipe-holistic-tasks@skellytracker", "mediapipe"),
    "hands": ("mediapipe-hands-tasks@skellytracker", "mediapipe_hands"),
    # SkellyTracker loads a pipeline of its experimental source only by an exact version.
    "experimental": ("rfdetr-rtmw-wholebody@roboflow-exporter==0.2.2-alpha.1", "rtmpose"),
}
BOARD_STAGE = "charuco"
FILES_ARE_MISSING = ("Model files of this pipeline are not on this computer. "
                     "Download them in the 2D tracking settings, then start again.")


def pipeline_name(pipeline: PipelineName) -> str:
    """The name that the pipeline file gives, or the id of the pipeline when the file gives none or is not on this computer."""
    from skellytracker.core.pipelines import PipelineNotFoundError, get_pipeline
    key = PIPELINES[pipeline][0]
    try:
        name = get_pipeline(key).name
    except PipelineNotFoundError:
        name = ""
    return name or key.partition("@")[0]


class PipelineSelection(BaseModel):
    """The user's choice of a pipeline. A config with no selection uses the legacy tracker."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    pipeline: PipelineName = "standard"
    execution_provider: str | None = Field(default=None, description="EP key of SkellyTracker. None selects the best one.")
    device: str | None = Field(default=None, description="GPU key of SkellyTracker. None selects the GPU.")
    precision: str | None = Field(default=None, description="Precision of the model files, for example fp16. None selects the best one.")
    confidence_threshold: float = Field(
        default=0.5, ge=0, le=1,
        description="An RTMW point with a lower score is missing. The score is calibrated: 0.5 is even odds.")

    @property
    def detector_type(self) -> str:
        return PIPELINES[self.pipeline][1]


class PipelineTracker:
    """A pipeline run in the place of a `TrackerLease`. The board detector stays a legacy tracker stage on the CPU."""

    def __init__(self, *, selection: PipelineSelection, camera_ids: tuple[str, ...], live: bool, board: Any = None,
                 timing_sink: Callable[[dict], None] | None = None, progress: Callable[[str], None] = lambda _: None,
                 stopped: Callable[[], bool] = lambda: False) -> None:
        """`progress` gets a text for the user. `stopped` tells a long start that the user stopped it."""
        from skellytracker.core.errors import EpUnavailableError, SessionCreationError, VRAMExhaustionError
        from skellytracker.core.pipelines import (
            PipelineNotFoundError, check_pipeline, load_pipeline, plan_pipeline_download, start_pipeline)

        self.tracker = self
        self._selection = selection
        self._board = board
        self._sizes: dict[str, tuple[int, ...]] = {}
        try:
            config = load_pipeline(PIPELINES[selection.pipeline][0])
        except PipelineNotFoundError as error:
            raise RuntimeError(FILES_ARE_MISSING) from error
        if selection.precision is not None:
            config = _with_precision(config, selection.precision)
        if timing_sink is not None:
            config = _with_timing_spans(config)
        provider, options, device, note, warning = None, None, None, None, None
        if check_pipeline(config).needs_execution_provider:
            _test_before_first_use(selection, progress, stopped)
            provider, options, device, note = _execution(selection)
            row = provider_row(provider)
            warning = allowed_message(row) if row else None

        def start(provider, options, device):
            return start_pipeline(config, camera_ids=list(camera_ids), running_mode="live" if live else "video",
                                  execution_provider=provider, ep_options=options, device=device, timing_sink=timing_sink)

        try:
            self._run = start(provider, options, device)
        except Exception as error:
            if plan_pipeline_download(PIPELINES[selection.pipeline][0]).items:
                raise RuntimeError(FILES_ARE_MISSING) from error
            # An EP that the user chose by name must not change without a message.
            if (not isinstance(error, (EpUnavailableError, SessionCreationError, VRAMExhaustionError))
                    or selection.execution_provider is not None or provider in (None, "cpu")):
                raise
            note = f"{provider} could not start, so tracking uses the CPU: {error}"
            logger.warning(note)
            self._run = start("cpu", None, None)
            warning = None
        self.provider_status = tuple(
            ModelProviderStatus(node, selection.execution_provider, (str(model["execution_provider"]),), warning or note,
                                note_dismissible=warning is None)
            for node, model in self._run.models.items() if model.get("execution_provider"))

    @property
    def models(self) -> tuple[dict, ...]:
        return tuple({"node": node, **model} for node, model in self._run.models.items())

    def process_batch(self, *, images: dict[str, NDArray[np.uint8]], frame_number: int, states: dict,
                      timestamp_ms: int | None = None) -> tuple[dict[str, Observation], dict]:
        from skellytracker.core.pipelines import Frame

        frames = {camera: Frame(image, frame_index=frame_number, timestamp_ms=timestamp_ms) for camera, image in images.items()}
        self._sizes |= {camera: image.shape for camera, image in images.items()}
        if self._run.running_mode == "video":
            # A video run needs each camera on each call. A camera whose video failed gets an empty image.
            for camera in self._run.camera_ids:
                if camera not in frames:
                    shape = self._sizes.get(camera, next(iter(images.values())).shape)
                    frames[camera] = Frame(np.zeros(shape, np.uint8), frame_index=frame_number, timestamp_ms=timestamp_ms)
        results = self._run.process_batch(frames)
        observations = {
            camera: Observation(frame_number=frame_number, image_size=image.shape[:2], stages=stages_from_result(
                results[camera], self._selection.detector_type, self._selection.confidence_threshold))
            for camera, image in images.items()}
        if self._board is not None:
            boards, states = self._board.tracker.process_batch(
                images=images, frame_number=frame_number, states=states, timestamp_ms=timestamp_ms)
            for camera, board in boards.items():
                observations[camera].stages.update(board.stages)
        return observations, states

    def close(self) -> None:
        self._run.close()
        if self._board is not None:
            self._board.close()


_CORRECT_BUT_SLOW: set[str] = set()
"""SkellyTracker repeats a test whose results were correct but partly from the CPU. One test for each app start is enough."""


def _test_before_first_use(selection: PipelineSelection, progress: Callable[[str], None], stopped: Callable[[], bool]) -> None:
    """Test an EP that needs no install, such as DirectML and Core ML: SkellyTracker tests the others at their install.

    SkellyTracker keeps a passed test until the graphics driver changes, so a later start does not wait.
    """
    from skellytracker.core import eps
    row = provider_row(selection.execution_provider or eps.recommend("performance").chosen.ep_key)
    if row is None or row.key == "cpu" or row.installed is not None or not row.usable or row.key in _CORRECT_BUT_SLOW:
        return
    device = selection.device or (row.devices[0].device_key if row.devices else None)
    # The user allowed it after a failed test, and only the user starts a new one.
    if row.failed_trial is not None and device in (None, row.checks[0].device_key):
        return
    progress(f"Testing {row.label} on this computer")
    verdict = eps.verify([row.key], device_key=device, cancel=SimpleNamespace(is_set=stopped))[0]
    if verdict.reason_code == "cancelled":
        raise CancelledError("Pipeline stopped")
    if verdict.reason_code == "cpu-nodes":
        _CORRECT_BUT_SLOW.add(row.key)
    if selection.execution_provider is not None and (message := stop_message(provider_row(row.key), device)):
        raise RuntimeError(f"{message} Select another Execution Provider in the 2D tracking settings, or check it again there.")


def _execution(selection: PipelineSelection) -> tuple[str, dict[str, str] | None, str | None, str | None]:
    """The provider, its options, the GPU, and a note for the user."""
    if selection.execution_provider is not None:
        row = provider_row(selection.execution_provider)
        moved = selection.device is None and row is not None and row.usable and stop_message(row)
        return selection.execution_provider, None, selection.device, f"{moved} Tracking uses it on {row.devices[0].name}." if moved else None
    from skellytracker.core import eps
    recommendation = eps.recommend("performance")
    chosen = recommendation.chosen
    note = None
    if (key := stopped_before(recommendation)) and (message := stop_message(row := provider_row(key))):
        note = (f"{message} {instead_message(provider_row(chosen.ep_key))} "
                f"You can {'check it' if can_check_again(row) else 'use it'} again in the 2D tracking settings.")
    elif chosen.ep_key == "cpu" and any(offer.kind == "add-pack" for offer in recommendation.offers):
        note = "Tracking uses the CPU. To use your graphics card, install its support in the 2D tracking settings."
    # The best options of a provider depend on the precision.
    options = (recommendation.options if selection.precision is None
               else eps.load_catalog().default_options(chosen.ep_key, selection.precision))
    return chosen.ep_key, dict(options) or None, chosen.device_key, note


def _with_precision(config, precision: str):
    """The pipeline config with one precision for each model. The start refuses a precision that a model does not have."""
    nodes = [node.model_copy(update={"params": node.params.model_copy(update={"precision": precision})})
             if node.type == "onnx_model" else node for node in config.nodes]
    return config.model_copy(update={"nodes": nodes})


def _with_timing_spans(config):
    """The pipeline config with the timing of each node and of the full call on."""
    from skellytracker.core.pipelines import list_node_types
    spans = {info.type: info.timing_spans for info in list_node_types()}
    names = [f"{node.id}.{span}" for node in config.nodes for span in spans[node.type]] + ["pipeline.run"]
    return config.model_copy(update={"instrumentation": config.instrumentation.model_copy(update={"timing_spans": names})})


def board_only(config: TrackerConfig) -> TrackerConfig | None:
    """The board stage of a tracker config, for the legacy tracker that runs beside a pipeline."""
    stages = [stage for stage in config.stages if stage.name == BOARD_STAGE]
    return TrackerConfig(stages=stages) if stages else None
