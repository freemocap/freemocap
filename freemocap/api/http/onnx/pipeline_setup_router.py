"""What the 2D tracking settings need to know about the pipelines, and the downloads that the user starts there."""
from dataclasses import asdict
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from freemocap.core.tracking.pipeline_tracker import PipelineName
from freemocap.core.tracking.provider_stops import allowed_message, can_check_again, instead_message, stop_message, stopped_before

pipeline_setup_router = APIRouter(prefix="/onnx/pipelines", tags=["ONNX"])


class PipelineDevice(BaseModel):
    key: str
    name: str | None


class PipelineLicence(BaseModel):
    name: str
    url: str


class PipelineExecutionProvider(BaseModel):
    key: str
    label: str
    description: str
    usable: bool
    experimental: bool
    installed: bool | None = Field(description="Null for an execution provider that needs no download.")
    stopped: str | None = Field(description="Why it is stopped after a failure on this computer. `allow` lets it run again.")
    warning: str | None = Field(description="It failed a test, and the user allowed it. `DELETE allow` stops it again.")
    can_check: bool = Field(description="A new test can end the stop or the warning.")
    reason: str | None = Field(description="Why it is not usable.")
    download_bytes: int
    licences: list[PipelineLicence]
    devices: list[PipelineDevice]


class PipelineModelFile(BaseModel):
    filename: str
    model: str
    bytes: int | None
    licence: str | None


class DownloadState(BaseModel):
    kind: Literal["execution_provider", "model_files", "execution_provider_check"]
    name: str
    state: Literal["running", "cancelling", "done", "cancelled", "failed"]
    phase: str | None
    bytes_done: int
    bytes_total: int | None
    error: str | None


class PipelineSetup(BaseModel):
    uses_execution_provider: bool = Field(description="False for a pipeline that runs only on the CPU.")
    precisions: list[str] = Field(description="The precisions that each model of the pipeline has.")
    execution_providers: list[PipelineExecutionProvider] = Field(description="In the order of preference.")
    auto: str = Field(description="The key of the execution provider that Auto selects now.")
    auto_stopped: str | None = Field(description="The key of the execution provider that Auto would select if a failure did not stop it.")
    auto_instead: str = Field(description="What Auto uses now, as a sentence for the user.")
    auto_install: str | None = Field(description="The key of a faster execution provider that Auto selects after its install.")
    auto_note: str | None = Field(description="What else can make Auto faster, for example a driver update.")
    description_error: str | None = Field(
        description="Why the description of the pipeline is not on this computer: its files are then not known. The next request tries again.")
    missing_files: list[PipelineModelFile]
    missing_bytes: int | None
    missing_hosts: list[str]
    download: DownloadState | None


class ExecutionProviderKey(BaseModel):
    execution_provider: str


class PipelineKey(BaseModel):
    pipeline: PipelineName


def _downloads():
    from freemocap.app.freemocap_application import get_freemocap_app
    return get_freemocap_app().tracking_downloads


def _state(job) -> DownloadState | None:
    return None if job is None else DownloadState(**asdict(job))


@pipeline_setup_router.get("/setup")
def get_pipeline_setup(pipeline: PipelineName) -> PipelineSetup:
    """The execution providers of this computer, and the model files that the pipeline still needs. It gets an absent description from the network."""
    from skellytracker.core import eps
    from skellytracker.core.pipelines import check_pipeline, load_pipeline

    from freemocap.core.tracking.pipeline_tracker import PIPELINES
    from freemocap.core.tracking.tracking_downloads import missing_model_files
    description_error = _downloads().get_description(pipeline)
    status, plan = eps.status(), missing_model_files(pipeline)
    offers = status.performance.offers
    model_licences = dict(plan.licenses) if plan else {}
    check = None if plan is None else check_pipeline(load_pipeline(PIPELINES[pipeline][0]))
    return PipelineSetup(
        uses_execution_provider=check is None or check.needs_execution_provider,
        precisions=list(check.precisions) if check else [],
        execution_providers=[PipelineExecutionProvider(
            key=row.key, label=row.label, description=row.description, usable=row.usable,
            experimental=row.catalog_status == "field-test", installed=row.installed,
            stopped=stop_message(row), warning=allowed_message(row), can_check=can_check_again(row), reason=row.reason,
            download_bytes=row.download_bytes, licences=[PipelineLicence(name=name, url=url) for name, url in row.licences],
            devices=[PipelineDevice(key=device.device_key, name=device.name) for device in row.devices],
        ) for row in status.eps if row.state != "unsupported"],
        auto=status.performance.chosen.ep_key,
        auto_stopped=stopped_before(status.performance),
        auto_instead=instead_message(next(row for row in status.eps if row.key == status.performance.chosen.ep_key)),
        auto_install=next((offer.ep_key for offer in offers if offer.kind == "add-pack"), None),
        auto_note=next((offer.note for offer in offers if offer.kind != "add-pack" and offer.note), None),
        description_error=description_error,
        missing_files=[PipelineModelFile(filename=item.filename, model=item.key, bytes=item.bytes,
                                         licence=model_licences.get(item.key)) for item in (plan.items if plan else ())],
        missing_bytes=plan.total_bytes if plan else None, missing_hosts=list(plan.hosts) if plan else [], download=_state(_downloads().job))


@pipeline_setup_router.get("/download")
def get_pipeline_download() -> DownloadState | None:
    """The running download, or how the last one ended."""
    return _state(_downloads().job)


@pipeline_setup_router.delete("/download")
def cancel_pipeline_download() -> DownloadState | None:
    return _state(_downloads().cancel())


@pipeline_setup_router.post("/download/model_files", status_code=202)
def download_pipeline_model_files(request: PipelineKey) -> DownloadState:
    from freemocap.core.tracking.tracking_downloads import DownloadRefusedError
    try:
        return _state(_downloads().download_model_files(request.pipeline))
    except DownloadRefusedError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@pipeline_setup_router.post("/download/execution_provider", status_code=202)
def download_pipeline_execution_provider(request: ExecutionProviderKey) -> DownloadState:
    from freemocap.core.tracking.tracking_downloads import DownloadRefusedError
    try:
        return _state(_downloads().install_execution_provider(request.execution_provider))
    except DownloadRefusedError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@pipeline_setup_router.post("/check", status_code=202)
def check_pipeline_execution_provider(request: ExecutionProviderKey) -> DownloadState:
    """Test again an execution provider that failed a test. It reports its progress as a download does."""
    from freemocap.api.http.onnx.system_information_router import posthoc_runs
    from freemocap.app.freemocap_application import get_freemocap_app
    from freemocap.core.tracking.tracking_downloads import DownloadRefusedError
    app = get_freemocap_app()
    if app.inference_service.run_models() or posthoc_runs(app.posthoc_pipeline_manager.pipelines):
        raise HTTPException(status_code=409, detail="Stop tracking first, then check again.")
    try:
        return _state(app.tracking_downloads.check_execution_provider(request.execution_provider))
    except DownloadRefusedError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@pipeline_setup_router.delete("/allow", status_code=204)
def stop_pipeline_execution_provider(execution_provider: str) -> None:
    """Stop an execution provider again that the user allowed after a failed test."""
    from skellytracker.core import eps
    from skellytracker.core.errors import EpRequestError
    try:
        eps.end_local_permission(execution_provider)
    except EpRequestError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@pipeline_setup_router.post("/allow", status_code=204)
def allow_pipeline_execution_provider(request: ExecutionProviderKey) -> None:
    """The user chose an experimental execution provider, or one that failed on this computer before."""
    from skellytracker.core import eps
    from skellytracker.core.errors import EpRequestError
    row = next((row for row in eps.status().eps if row.key == request.execution_provider), None)
    if row is None or row.state == "unsupported":
        raise HTTPException(status_code=404, detail=f"{request.execution_provider} cannot run on this computer.")
    if row.catalog_status == "field-test":
        eps.opt_in_field_test(row.key)
    try:
        eps.clear_local_failure(row.key)
    except EpRequestError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
