import logging
import re

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from freemocap.api.middleware.add_middleware import add_middleware


def _build_app() -> FastAPI:
    app = FastAPI()
    add_middleware(app)

    @app.get("/boom")
    async def boom():
        raise ValueError("synthetic failure")

    @app.get("/ok")
    async def ok():
        return {"status": "ok"}

    return app


def test_exception_elapsed_time_uses_perf_counter(caplog):
    app = _build_app()
    with caplog.at_level(logging.ERROR, logger="freemocap.api.middleware.add_middleware"):
        with TestClient(app, raise_server_exceptions=True) as client:
            with pytest.raises(ValueError, match="synthetic failure"):
                client.get("/boom")

    exception_logs = [record.getMessage() for record in caplog.records if "Request EXCEPTION:" in record.getMessage()]
    assert len(exception_logs) == 1
    match = re.search(r"failed in ([0-9.]+)s", exception_logs[0])
    assert match is not None
    elapsed = float(match.group(1))
    assert 0.0 <= elapsed < 60.0


@pytest.mark.asyncio
async def test_client_disconnect_no_response_returns_499_without_error_log(caplog):
    app = FastAPI()
    add_middleware(app)
    middleware_dispatch = app.user_middleware[0].kwargs["dispatch"]

    class _FakeRequest:
        method = "GET"
        url = type("Url", (), {"path": "/freemocap/recordings/x/playback/bundle", "__str__": lambda self: "http://test/bundle"})()

        async def body(self) -> bytes:
            return b""

        async def is_disconnected(self) -> bool:
            return True

    async def _call_next(_request):
        raise RuntimeError("No response returned.")

    with caplog.at_level(logging.DEBUG, logger="freemocap.api.middleware.add_middleware"):
        response = await middleware_dispatch(_FakeRequest(), _call_next)

    assert response.status_code == 499
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]
    assert any("Client disconnected before response" in r.getMessage() for r in caplog.records)


@pytest.mark.asyncio
async def test_connected_no_response_still_logs_error_and_reraises(caplog):
    app = FastAPI()
    add_middleware(app)
    middleware_dispatch = app.user_middleware[0].kwargs["dispatch"]

    class _FakeRequest:
        method = "GET"
        url = type("Url", (), {"path": "/freemocap/recordings/x/playback/bundle", "__str__": lambda self: "http://test/bundle"})()

        async def body(self) -> bytes:
            return b""

        async def is_disconnected(self) -> bool:
            return False

    async def _call_next(_request):
        raise RuntimeError("No response returned.")

    with caplog.at_level(logging.ERROR, logger="freemocap.api.middleware.add_middleware"):
        with pytest.raises(RuntimeError, match="No response returned."):
            await middleware_dispatch(_FakeRequest(), _call_next)

    assert any("Request EXCEPTION:" in r.getMessage() for r in caplog.records)
