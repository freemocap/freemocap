"""Download what a SkellyTracker pipeline needs: the pack of an execution provider (EP) and the model files.

A download of models or software starts only on a request of the user. The small description files come by themselves. The server always makes its own plan, so a client never gives an
address. One download runs at a time, beside a running pipeline: the next start of tracking uses the new files.
"""
from collections.abc import Callable
from dataclasses import dataclass, field, replace
import logging
import threading
from typing import Literal

from freemocap.core.tracking.pipeline_tracker import PIPELINES, PipelineName, pipeline_name
from freemocap.core.tracking.provider_stops import can_check_again, provider_row, stop_message

logger = logging.getLogger(__name__)

SHUTDOWN_GRACE_SECONDS = 5.0


class DownloadRefusedError(RuntimeError):
    """The download cannot start now, or there is nothing to download."""


@dataclass(frozen=True)
class DownloadJob:
    kind: Literal["execution_provider", "model_files", "execution_provider_check"]
    name: str
    """The EP key or the pipeline."""
    state: Literal["running", "cancelling", "done", "cancelled", "failed"] = "running"
    phase: str | None = None
    bytes_done: int = 0
    bytes_total: int | None = None
    error: str | None = None


def missing_model_files(pipeline: PipelineName):
    """SkellyTracker's `ModelDownloadPlan` of the absent files of a pipeline. It uses no network.

    None when the description of the pipeline is absent too: then its files are not known yet.
    """
    from skellytracker.core.pipelines import PipelineNotFoundError, plan_pipeline_download
    try:
        return plan_pipeline_download(PIPELINES[pipeline][0])
    except PipelineNotFoundError:
        return None


@dataclass
class TrackingDownloads:
    job: DownloadJob | None = None
    """The running download, or how the last one ended."""
    pipelines: dict[str, dict] = field(default_factory=dict)
    """The name of each pipeline, and `needs_download`. The status messages of the server hold it."""
    _lock: threading.Lock = field(default_factory=threading.Lock)
    _description_lock: threading.Lock = field(default_factory=threading.Lock)
    _cancel: threading.Event = field(default_factory=threading.Event)
    _thread: threading.Thread | None = None

    def read_pipelines(self) -> None:
        """Read the pipelines again. It reads many files, so it never runs on the event loop."""
        found = {}
        for pipeline in PIPELINES:
            try:
                plan = missing_model_files(pipeline)
                found[pipeline] = {"name": pipeline_name(pipeline), "needs_download": plan is None or bool(plan.items)}
            except Exception:  # noqa: BLE001 - one bad pipeline file must not hide the others
                logger.exception("Could not read the pipeline %s", pipeline)
        self.pipelines = found

    def start(self) -> None:
        """Read the pipelines, and get each description that is absent. A server without a network still starts."""
        # Load these before the thread starts: Python refuses an import that meets the same import in another thread,
        # so a request during startup, such as `/shutdown`, would fail.
        import skellytracker.core.eps
        import skellytracker.core.pipelines  # noqa: F401

        def work() -> None:
            self.read_pipelines()
            for pipeline in PIPELINES:
                self.get_description(pipeline)

        threading.Thread(target=work, name="ReadPipelines", daemon=True).start()

    def get_description(self, pipeline: PipelineName) -> str | None:
        """Get the small description files of a pipeline when they are absent. Return why they are still absent."""
        with self._description_lock:
            try:
                if missing_model_files(pipeline) is not None:
                    return None
                from skellytracker.core.detectors import refresh_model_source
                refresh_model_source("experimental")
                if missing_model_files(pipeline) is None:
                    return "This version of the pipeline is no longer available. Update FreeMoCap."
            except Exception as error:  # noqa: BLE001 - the user sees why, and the next request tries again
                logger.warning("Could not get the description of the pipeline %s: %s", pipeline, error)
                return str(error) or type(error).__name__
        self.read_pipelines()
        return None

    def install_execution_provider(self, key: str) -> DownloadJob:
        from skellytracker.core import eps
        from skellytracker.core.errors import EpRequestError, EpUnavailableError
        row = provider_row(key)
        if row is None or row.state == "unsupported" or row.installed is None:
            raise DownloadRefusedError(f"{row.label if row else key} has no download for this computer.")
        if row.installed:
            raise DownloadRefusedError(f"{row.label} is installed.")
        try:
            plan = eps.plan_install([key], field_test=True)
        except (EpRequestError, EpUnavailableError) as error:
            raise DownloadRefusedError(str(error)) from error

        def work(cancel: threading.Event) -> dict:
            if row.catalog_status == "field-test":
                eps.opt_in_field_test(key)
            result = eps.install(plan, cancel=cancel, progress=lambda event: self._update(
                phase=event.phase, bytes_done=event.bytes_done, bytes_total=event.bytes_total or None))
            if key in result.ok:
                return {"state": "done"}
            if key in result.cancelled:
                return {"state": "cancelled"}
            if [code for _, code, _ in result.failed] == ["verify-failed"] and stop_message(provider_row(key)):
                return {"state": "done"}  # the files are installed, and the settings show why the provider is stopped
            return {"state": "failed", "error": "; ".join(message for _, _, message in result.failed) or "The install failed."}

        return self._start(DownloadJob("execution_provider", key, bytes_total=row.download_bytes or None), work)

    def check_execution_provider(self, key: str) -> DownloadJob:
        """Test again an EP that a failed test stopped. A passed test ends the stop."""
        from skellytracker.core import eps
        row = provider_row(key)
        if row is None or not can_check_again(row):
            raise DownloadRefusedError(f"{row.label if row else key} has no failed test to repeat.")

        def work(cancel: threading.Event) -> dict:
            verdict = eps.verify([key], force=True, cancel=cancel)[0]
            if verdict.reason_code == "cancelled":
                return {"state": "cancelled"}
            if verdict.ok or verdict.reason_code == "cpu-nodes":
                return {"state": "done"}
            return {"state": "failed", "error": verdict.reason}

        return self._start(DownloadJob("execution_provider_check", key, phase="verify"), work)

    def download_model_files(self, pipeline: PipelineName) -> DownloadJob:
        plan = missing_model_files(pipeline)
        if plan is None:
            raise DownloadRefusedError("The description of this pipeline is not on this computer.")
        if not plan.items:
            raise DownloadRefusedError("All model files of this pipeline are on this computer.")

        def work(cancel: threading.Event) -> dict:
            from skellytracker.core.detectors import DownloadCancelledError, download_models
            done: dict[str, int] = {}

            def progress(item, bytes_done: int) -> None:
                done[f"{item.key}:{item.filename}"] = bytes_done
                self._update(phase="download", bytes_done=sum(done.values()))

            try:
                download_models(plan, progress=progress, cancel=cancel)
            except DownloadCancelledError:
                return {"state": "cancelled"}
            return {"state": "done"}

        return self._start(DownloadJob("model_files", pipeline, bytes_total=plan.total_bytes), work)

    def _start(self, job: DownloadJob, work: Callable[[threading.Event], dict]) -> DownloadJob:
        with self._lock:
            if self.job is not None and self.job.state in ("running", "cancelling"):
                raise DownloadRefusedError("Another download is running. Start this one when it ends.")
            self._cancel = threading.Event()
            self._thread = threading.Thread(target=self._run, args=(job, work, self._cancel), name="TrackingDownload", daemon=True)
            self._thread.start()
            self.job = job
        logger.info("Download of %s started", job.name)
        return job

    def _run(self, job: DownloadJob, work: Callable[[threading.Event], dict], cancel: threading.Event) -> None:
        try:
            ended = work(cancel)
        except Exception as error:  # noqa: BLE001 - the user sees how the download ended
            logger.exception("Download of %s failed", job.name)
            ended = {"state": "failed", "error": str(error) or type(error).__name__}
        if job.kind == "model_files":
            self.read_pipelines()
        self._update(**ended)
        logger.info("Download of %s ended: %s", job.name, ended["state"])

    def _update(self, **changes) -> None:
        with self._lock:
            self.job = replace(self.job, **changes)

    def cancel(self) -> DownloadJob | None:
        """Ask the running download to stop. The partial file stays, and the next download continues it."""
        with self._lock:
            if self.job is not None and self.job.state == "running":
                self._cancel.set()
                self.job = replace(self.job, state="cancelling")
            return self.job

    def close(self) -> None:
        self._cancel.set()
        if self._thread is not None:
            self._thread.join(timeout=SHUTDOWN_GRACE_SECONDS)
