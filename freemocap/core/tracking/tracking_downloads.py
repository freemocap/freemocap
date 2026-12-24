"""The pipelines that SkellyTracker offers, and the download of what they need: the pack of an execution provider (EP) and the model files.

A download of models or software starts only on a request of the user. The small description files come by themselves. The server always makes its own plan, so a client never gives an
address. One download runs at a time, beside a running pipeline: the next start of tracking uses the new files.
"""
from collections.abc import Callable
from dataclasses import dataclass, field, replace
import logging
import threading
from typing import Literal

from freemocap.core.tracking.pipeline_tracker import RECORDING_NEEDS

logger = logging.getLogger(__name__)

SHUTDOWN_GRACE_SECONDS = 5.0


class DownloadRefusedError(RuntimeError):
    """The download cannot start now, or there is nothing to download."""


@dataclass(frozen=True)
class DownloadJob:
    kind: Literal["execution_provider", "model_files", "execution_provider_check"]
    name: str
    """The EP key, or the key of the pipeline: empty for the default one."""
    state: Literal["running", "cancelling", "done", "cancelled", "failed"] = "running"
    phase: str | None = None
    bytes_done: int = 0
    bytes_total: int | None = None
    error: str | None = None


def missing_model_files(pipeline: str | None):
    """SkellyTracker's `ModelDownloadPlan` of the absent files of a pipeline. None is the default pipeline. It uses no network."""
    from skellytracker.core.pipelines import load_offered_pipeline, plan_pipeline_download
    return plan_pipeline_download(load_offered_pipeline(pipeline))


def _for_the_user(offer) -> dict:
    """An offer of SkellyTracker, with the reason why a recording cannot use it."""
    gives = offer.layout.gives if offer.layout else ()
    recording_problem = None if offer.problem or RECORDING_NEEDS in gives else (
        f"This pipeline finds no {RECORDING_NEEDS}, so it is for real-time processing only.")
    shown = ("key", "name", "description", "version", "is_default", "experimental", "made_by_user", "problem", "needs_download", "needs_execution_provider")
    return {name: getattr(offer, name) for name in shown} | {"recording_problem": recording_problem}


@dataclass
class TrackingDownloads:
    job: DownloadJob | None = None
    """The running download, or how the last one ended."""
    pipelines: list[dict] = field(default_factory=list)
    """The offers of SkellyTracker in the order of the menu. The status messages of the server hold them."""
    _lock: threading.Lock = field(default_factory=threading.Lock)
    _description_lock: threading.Lock = field(default_factory=threading.Lock)
    _cancel: threading.Event = field(default_factory=threading.Event)
    _thread: threading.Thread | None = None

    def read_pipelines(self) -> None:
        """Read the pipelines again. It reads many files, so it never runs on the event loop."""
        from skellytracker.core.pipelines import list_pipeline_offers
        try:
            self.pipelines = [_for_the_user(offer) for offer in list_pipeline_offers()]
        except Exception:  # noqa: BLE001 - the last list stays, and tracking continues
            logger.exception("Could not read the pipelines")

    def start(self) -> None:
        """Read the pipelines, and get each description that is absent. A server without a network still starts."""
        # Load these before the thread starts: Python refuses an import that meets the same import in another thread,
        # so a request during startup, such as `/shutdown`, would fail.
        import skellytracker.core.eps
        import skellytracker.core.pipelines  # noqa: F401

        def work() -> None:
            self.read_pipelines()
            self.refresh()

        threading.Thread(target=work, name="ReadPipelines", daemon=True).start()

    def refresh(self, wanted: str | None = None) -> str | None:
        """Let SkellyTracker get the small description files that it needs, and read the list again. Return why `wanted` is absent."""
        from skellytracker.core.pipelines import refresh_pipeline_offers
        with self._description_lock:
            try:
                absent = refresh_pipeline_offers(wanted=wanted)
            except Exception as error:  # noqa: BLE001 - the user sees why, and the next request tries again
                logger.warning("Could not refresh the pipelines: %s", error)
                absent = str(error) or type(error).__name__
            self.read_pipelines()
        return absent

    def find(self, pipeline: str | None) -> str | None:
        """Read the list again, and get the description of an experimental `pipeline` that is absent. Return why it is still absent."""
        if pipeline is not None:
            return self.refresh(pipeline)
        self.read_pipelines()
        return None

    def install_execution_provider(self, key: str) -> DownloadJob:
        from skellytracker.core.eps import install_job
        return self._start_provider_job("execution_provider", key, install_job)

    def check_execution_provider(self, key: str) -> DownloadJob:
        """Test again an EP that a failed test stopped. A passed test ends the stop."""
        from skellytracker.core.eps import check_again_job
        return self._start_provider_job("execution_provider_check", key, check_again_job, phase="verify")

    def _start_provider_job(self, kind, key: str, make_job, phase: str | None = None) -> DownloadJob:
        from skellytracker.core.errors import EpRequestError, EpUnavailableError
        try:
            job = make_job(key)
        except (EpRequestError, EpUnavailableError) as error:
            raise DownloadRefusedError(str(error)) from error

        def work(cancel: threading.Event) -> dict:
            result = job.run(cancel, lambda event: self._update(
                phase=event.phase, bytes_done=event.bytes_done, bytes_total=event.bytes_total or None))
            return {"state": result.state, "error": result.error}

        return self._start(DownloadJob(kind, key, phase=phase, bytes_total=job.download_bytes or None), work)

    def download_model_files(self, pipeline: str | None) -> DownloadJob:
        try:
            plan = missing_model_files(pipeline)
        except (KeyError, ValueError, RuntimeError, OSError) as error:
            raise DownloadRefusedError(str(error)) from error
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

        return self._start(DownloadJob("model_files", pipeline or "", bytes_total=plan.total_bytes), work)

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
