"""Facts about this computer and the models of each live run, for the pipeline metrics window.

An allow-list of skellytracker's fields: no absolute path, no hostname and no GPU UUID.
"""
from fastapi import APIRouter
from pydantic import BaseModel

system_information_router = APIRouter(prefix="/onnx", tags=["ONNX"])


class SystemHost(BaseModel):
    os_name: str
    os_release: str
    os_version: str
    os_build: str | None
    arch: str
    cpu_name: str | None
    cpu_physical_cores: int | None
    cpu_logical_cores: int | None
    cpu_max_frequency_hz: int | None
    memory_total_bytes: int
    is_wsl: bool
    is_vm: bool | None
    hypervisor: str | None
    container_runtime: str | None
    probe_errors: list[str]


class SystemGpu(BaseModel):
    """`device_key` is None for a GPU with no PCI ids."""
    device_key: str | None
    name: str | None
    vendor: str
    driver_version: str | None
    vram_total_bytes: int | None
    is_integrated: bool | None
    compute_capability: str | None
    brand: str | None


class LoadedLibrary(BaseModel):
    name: str
    version: str | None
    source: str


class SystemRuntime(BaseModel):
    python_implementation: str
    python_version: str
    python_build: str
    python_compiler: str
    skellytracker_version: str
    skellytracker_commit: str | None
    ort_version: str | None
    ort_packages: list[str]
    ort_ep_names: list[str]
    mediapipe_version: str | None
    driver_supported_cuda_version: str | None
    loaded_libraries: list[LoadedLibrary]
    probe_errors: list[str]


class SystemEpDevice(BaseModel):
    key: str
    name: str | None


class SystemEpRow(BaseModel):
    key: str
    label: str
    state: str
    usable: bool
    install_hint: str | None
    failed_test: str | None
    """The technical text of the last failed test, with the measured difference and the limit."""
    devices: list[SystemEpDevice]


class SystemEpCandidate(BaseModel):
    ep_key: str
    device_key: str | None
    status: str
    reason: str | None


class SystemRecommendation(BaseModel):
    """skellytracker's performance recommendation for this host."""
    hardware_class: str
    chosen: SystemEpCandidate
    precision: str
    skipped: list[SystemEpCandidate]
    offers: list[str]


class SystemEpStatus(BaseModel):
    ort_version: str | None
    core_matches_pin: bool
    providers: list[SystemEpRow]
    recommendation: SystemRecommendation
    warnings: list[str]


class SystemRunModel(BaseModel):
    """One model of a run. The legacy tracker reports only its name and execution provider."""
    node: str
    key: str | None
    version: str | None
    size: str | None
    precision: str | None
    execution_provider: str | None
    devices: list[str]


class SystemRun(BaseModel):
    """A live run: `mode` and `pipeline_id` name it as its pipeline_timing messages do."""
    mode: str
    pipeline_id: str
    models: list[SystemRunModel]


class SystemInformationResponse(BaseModel):
    host: SystemHost
    gpus: list[SystemGpu]
    runtime: SystemRuntime
    execution_providers: SystemEpStatus
    runs: list[SystemRun]


def _candidate(candidate) -> SystemEpCandidate:
    return SystemEpCandidate(ep_key=candidate.ep_key, device_key=candidate.device_key, status=str(candidate.status),
                             reason=candidate.reason)


def _run_model(model: dict, gpu_names: dict[str, str | None]) -> SystemRunModel:
    device = model.get("device")
    keys = [] if device is None else [device] if isinstance(device, str) else device
    return SystemRunModel(
        node=model["node"], key=model.get("key"), version=model.get("version"), size=model.get("size"),
        precision=model.get("precision"), execution_provider=model.get("execution_provider"),
        devices=[gpu_names.get(key) or key for key in keys])


def posthoc_runs(pipelines: dict) -> list[dict]:
    """The models of each posthoc run, which has its own inference service."""
    from freemocap.core.pipeline.posthoc.mocap_pipeline import MocapPipeline
    return [{**run, "pipeline_id": pipeline_id}
            for pipeline_id, pipeline in list(pipelines.items())
            if isinstance(pipeline, MocapPipeline) and pipeline.alive
            and pipeline.tracking_report is not None and pipeline.tracking_report.inference_service is not None
            for run in pipeline.tracking_report.inference_service.run_models()]


def system_information(live_runs: list[dict]) -> SystemInformationResponse:
    """`live_runs` is `InferenceService.run_models()`, with the `pipeline_id` that the timing messages of the run have."""
    from skellytracker.core.eps import status
    from skellytracker.core.system import gpu_device_keys, probe_environment, probe_host, probe_loaded_libraries, probe_runtime
    host, runtime, python, loaded, eps = probe_host(), probe_runtime(), probe_environment().python, probe_loaded_libraries(), status()
    device_keys = {gpu.key: device_key for device_key, gpu in gpu_device_keys(host)}
    gpus = [SystemGpu(device_key=device_keys.get(gpu.key), name=gpu.name, vendor=gpu.vendor, driver_version=gpu.driver_version,
                      vram_total_bytes=gpu.vram_total_bytes, is_integrated=gpu.is_integrated,
                      compute_capability=gpu.nvidia.compute_capability if gpu.nvidia else None,
                      brand=gpu.nvidia.brand if gpu.nvidia else None) for gpu in host.gpus]
    gpu_names = {gpu.device_key: gpu.name for gpu in gpus if gpu.device_key}
    libraries = [*loaded.libraries, *(loaded.nvidia.libraries if loaded.nvidia else ())]
    performance = eps.performance
    return SystemInformationResponse(
        host=SystemHost(
            os_name=host.os_name, os_release=host.os_release, os_version=host.os_version,
            os_build=None if host.os_build is None else str(host.os_build), arch=host.arch, cpu_name=host.cpu_name,
            cpu_physical_cores=host.cpu_physical_cores, cpu_logical_cores=host.cpu_logical_cores,
            cpu_max_frequency_hz=host.cpu_max_frequency_hz, memory_total_bytes=host.memory_total_bytes,
            is_wsl=host.virtualization.is_wsl, is_vm=host.virtualization.is_vm, hypervisor=host.virtualization.hypervisor,
            container_runtime=host.container.runtime if host.container else None, probe_errors=list(host.probe_errors)),
        gpus=gpus,
        runtime=SystemRuntime(
            python_implementation=python.implementation, python_version=python.version, python_build=python.build,
            python_compiler=python.compiler, skellytracker_version=runtime.skellytracker_version,
            skellytracker_commit=runtime.skellytracker_commit, ort_version=runtime.ort_version,
            ort_packages=list(runtime.ort_packages), ort_ep_names=list(runtime.ep_names),
            mediapipe_version=runtime.mediapipe_version,
            driver_supported_cuda_version=runtime.nvidia.driver_supported_cuda_version if runtime.nvidia else None,
            loaded_libraries=[LoadedLibrary(name=library.name, version=library.version, source=library.source) for library in libraries],
            probe_errors=[*runtime.probe_errors, *loaded.probe_errors]),
        execution_providers=SystemEpStatus(
            ort_version=eps.ort_version, core_matches_pin=eps.core_matches_pin,
            providers=[SystemEpRow(
                key=row.key, label=row.label, state=str(row.state), usable=row.usable, install_hint=row.install_hint, failed_test=row.failed_trial_detail,
                devices=[SystemEpDevice(key=device.device_key, name=device.name) for device in row.devices]) for row in eps.eps],
            recommendation=SystemRecommendation(
                hardware_class=performance.hardware_class, chosen=_candidate(performance.chosen), precision=performance.precision,
                skipped=[_candidate(candidate) for candidate in performance.skipped],
                offers=[offer.note for offer in performance.offers if offer.note]),
            warnings=list(eps.warnings)),
        runs=[SystemRun(mode=run["mode"], pipeline_id=run["pipeline_id"],
                        models=[_run_model(model, gpu_names) for model in run["models"]]) for run in live_runs],
    )


@system_information_router.get("/system_information")
def get_system_information() -> SystemInformationResponse:
    """The host, GPUs, runtime, execution providers and the models of each live run.

    The probes cache themselves; the loaded libraries are read on each request, because a session loads its own."""
    from freemocap.app.freemocap_application import get_freemocap_app
    app = get_freemocap_app()
    return system_information(app.inference_service.run_models() + posthoc_runs(app.posthoc_pipeline_manager.pipelines))
