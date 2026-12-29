"""Read-only FreeMoCapRuntimeProvider backed by a running FreeMoCap FastAPI app."""

from __future__ import annotations

import logging
import os
from pathlib import Path
import time
from typing import Any

from fastapi import FastAPI
from freemocap_mcp import ServerHealthSnapshot

import freemocap
from freemocap.app.freemocap_application import get_freemocap_app
from freemocap.system.default_paths import (
    LOG_FILE_FOLDER_NAME,
    LOGS_INFO_AND_SETTINGS_FOLDER_NAME,
    get_default_freemocap_base_folder_path,
    get_default_freemocap_recordings_path,
)


def _discover_active_log_file() -> Path | None:
    for handler in logging.getLogger().handlers:
        base_filename = getattr(handler, "baseFilename", None)
        if isinstance(base_filename, str) and base_filename:
            return Path(base_filename)
    return None


def _collect_live_runtime_state() -> tuple[list[str], int | None, dict[str, Any]]:
    active_tasks: list[str] = []
    connected_cameras: int | None = None
    extra: dict[str, Any] = {}

    try:
        core_app = get_freemocap_app()
    except Exception:
        return active_tasks, connected_cameras, extra

    posthoc_manager = getattr(core_app, "posthoc_pipeline_manager", None)
    if posthoc_manager is not None:
        pipelines = getattr(posthoc_manager, "pipelines", None)
        if isinstance(pipelines, dict):
            active_tasks.extend(f"posthoc:{task_id}" for task_id in pipelines)

    sync_manager = getattr(core_app, "sync_job_manager", None)
    if sync_manager is not None:
        jobs = getattr(sync_manager, "jobs", None)
        if isinstance(jobs, dict):
            active_tasks.extend(f"sync:{job_id}" for job_id in jobs)

    realtime_manager = getattr(core_app, "realtime_pipeline_manager", None)
    if realtime_manager is not None:
        realtime_pipeline = getattr(realtime_manager, "pipeline", None)
        if realtime_pipeline is not None and getattr(realtime_pipeline, "alive", False):
            active_tasks.append("realtime:active")

    camera_manager = getattr(core_app, "camera_group_manager", None)
    if camera_manager is not None:
        group = getattr(camera_manager, "camera_group", None)
        if group is not None:
            cameras = getattr(group, "cameras", None)
            if cameras is not None:
                try:
                    connected_cameras = len(cameras)
                except TypeError:
                    connected_cameras = None
        else:
            connected_cameras = 0

    return active_tasks, connected_cameras, extra


class CoreMCPRuntimeProvider:
    """Read-only FreeMoCapRuntimeProvider attached to the live FreeMoCap FastAPI app."""

    def __init__(self, fastapi_app: FastAPI) -> None:
        self._app = fastapi_app
        self._started_at = time.monotonic()

    def get_data_dir(self) -> Path:
        return Path(get_default_freemocap_base_folder_path())

    def get_recordings_dir(self) -> Path:
        return Path(get_default_freemocap_recordings_path())

    def get_log_dir(self) -> Path:
        return self.get_data_dir() / LOGS_INFO_AND_SETTINGS_FOLDER_NAME / LOG_FILE_FOLDER_NAME

    def get_active_log_file(self) -> Path | None:
        return _discover_active_log_file()

    def get_server_health(self) -> ServerHealthSnapshot:
        fatal_error = getattr(self._app.state, "fatal_error", None)
        active_tasks, connected_cameras, extra = _collect_live_runtime_state()
        extra["pid"] = os.getpid()
        port = getattr(self._app.state, "port", None)
        if port is not None:
            extra["port"] = port
        if fatal_error is not None:
            extra["fatal_error"] = str(fatal_error)

        active_log = self.get_active_log_file()
        return ServerHealthSnapshot(
            status="degraded" if fatal_error is not None else "ok",
            server_mode="attached",
            freemocap_version=getattr(freemocap, "__version__", None),
            uptime_seconds=round(time.monotonic() - self._started_at, 3),
            log_dir=str(self.get_log_dir()),
            active_log_file=str(active_log) if active_log is not None else None,
            data_dir=str(self.get_data_dir()),
            recordings_dir=str(self.get_recordings_dir()),
            active_tasks=active_tasks,
            connected_cameras=connected_cameras,
            extra=extra,
        )
