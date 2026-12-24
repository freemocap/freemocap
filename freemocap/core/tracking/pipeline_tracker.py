"""Run a SkellyTracker pipeline in the place of the legacy `Tracker`.

The observations have the layout and the point names of the legacy preset, so mappings, streaming and saved
recordings are the same for both engines.
"""
from collections.abc import Callable
from typing import Any

import numpy as np
from numpy.typing import NDArray
from pydantic import BaseModel, ConfigDict, Field
from skellytracker.core import TrackerConfig
from skellytracker.core.data_primitives.observation import Observation
from skellytracker.core.io.pipeline_observations import stages_from_result

from freemocap.core.tracking.execution_providers import ModelProviderStatus

BOARD_STAGE = "charuco"
RECORDING_NEEDS = "body"
"""What a pipeline must find for the processing of a recording: the skeleton starts from the body."""
FILES_ARE_MISSING = ("Model files of this pipeline are not on this computer. "
                     "Download them in the 2D tracking settings, then start again.")
_REMEDIES = {
    "check": "You can check it again in the 2D tracking settings.",
    "allow": "You can use it again in the 2D tracking settings.",
    "install": "You can install it in the 2D tracking settings.",
}


class UsedPipeline(BaseModel):
    """What SkellyTracker gave for the choice of the user. A recording keeps it, also after the user changes the pipeline."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    key: str
    version: str
    name: str
    layout: str = Field(description="The legacy preset with the same points.")
    gives: tuple[str, ...] = Field(description="What the pipeline finds, for example the body.")
    config: dict[str, Any] = Field(description="The full contents of the pipeline file.")


class PipelineSelection(BaseModel):
    """The user's choice of a pipeline. A config with no selection uses the legacy tracker."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    pipeline: str | None = Field(default=None, description="Key of a pipeline of SkellyTracker. None selects its default.")
    execution_provider: str | None = Field(default=None, description="EP key of SkellyTracker. None selects the best one.")
    device: str | None = Field(default=None, description="GPU key of SkellyTracker. None selects the GPU.")
    precision: str | None = Field(default=None, description="Precision of the model files, for example fp16. None selects the best one.")
    confidence_threshold: float = Field(
        default=0.5, ge=0, le=1,
        description="A point with a lower score is missing. The score is calibrated: 0.5 is even odds.")
    used: UsedPipeline | None = Field(default=None, description="The server fills it. A client leaves it out.")

    def resolved(self) -> "PipelineSelection":
        """The selection with the pipeline as it is now on this computer. Raise ValueError with the reason when it cannot track."""
        # A client can send back the contents of the pipeline that ran before, together with a new choice.
        if self.used is not None and self.used.key == self.pipeline:
            return self
        from skellytracker.core.pipelines import export_pipeline, load_offered_pipeline, pipeline_layout
        try:
            config = load_offered_pipeline(self.pipeline)
            layout = pipeline_layout(config)
        except (KeyError, ValueError, RuntimeError, OSError) as error:
            reason = error.args[0] if isinstance(error, KeyError) and error.args else error
            raise ValueError(f"The pipeline {self.pipeline or ''} cannot track: {reason}") from error
        key = f"{config.pipeline_id}@{config.source.name}"
        used = UsedPipeline(key=key, version=config.source.version, name=config.name or config.pipeline_id,
                            layout=layout.preset, gives=layout.gives, config=export_pipeline(config))
        return self.model_copy(update={"pipeline": key, "used": used})

    @property
    def detector_type(self) -> str:
        return self.resolved().used.layout


class PipelineTracker:
    """A pipeline run in the place of a `TrackerLease`. The board detector stays a legacy tracker stage on the CPU."""

    def __init__(self, *, selection: PipelineSelection, camera_ids: tuple[str, ...], live: bool, board: Any = None,
                 timing_sink: Callable[[dict], None] | None = None, progress: Callable[[str], None] = lambda _: None,
                 stopped: Callable[[], bool] = lambda: False) -> None:
        """`progress` gets a text for the user. `stopped` tells a long start that the user stopped it."""
        from skellytracker.core.eps import EpStoppedError
        from skellytracker.core.pipelines import load_pipeline, plan_pipeline_download, start_pipeline_for_user

        self.tracker = self
        self._selection = selection = selection.resolved()
        self._board = board
        self._sizes: dict[str, tuple[int, ...]] = {}
        config = load_pipeline(selection.used.config)
        if timing_sink is not None:
            config = _with_timing_spans(config)
        try:
            self._run, choice = start_pipeline_for_user(
                config, execution_provider=selection.execution_provider, device=selection.device, precision=selection.precision,
                progress=progress, stopped=stopped, camera_ids=list(camera_ids), running_mode="live" if live else "video",
                timing_sink=timing_sink)
        except EpStoppedError as error:
            raise RuntimeError(f"{error} Select another Execution Provider in the 2D tracking settings, or check it again there.") from error
        except Exception as error:
            if plan_pipeline_download(config).items:
                raise RuntimeError(FILES_ARE_MISSING) from error
            raise
        note = " ".join(text for text in (choice.note, _REMEDIES.get(choice.remedy)) if text) or None if choice else None
        warning = choice.warning if choice else None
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
