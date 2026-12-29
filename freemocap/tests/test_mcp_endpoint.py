"""Integration tests for FreeMoCap Core's mounted /mcp Streamable HTTP endpoint."""

from __future__ import annotations

from contextlib import asynccontextmanager
import json
from pathlib import Path

from fastapi import FastAPI
from freemocap_mcp import create_mcp_asgi_app
import httpx
import pytest
from skellylogs import LogLevels, configure_logging

import freemocap
from freemocap.api.mcp import CoreMCPRuntimeProvider
from freemocap.api.middleware.add_middleware import add_middleware
from freemocap.api.middleware.cors import cors
from freemocap.app.app import _register_routes


def _parse_mcp_response(response: httpx.Response) -> dict:
    content_type = response.headers.get("content-type", "")
    if content_type.startswith("application/json"):
        return response.json()
    for line in response.text.splitlines():
        if line.startswith("data:"):
            payload = line[len("data:") :].strip()
            if payload:
                return json.loads(payload)
    raise AssertionError(f"Could not parse MCP response: {response.text!r}")


def _extract_tool_json(rpc_response: dict) -> dict:
    result = rpc_response["result"]
    if "structuredContent" in result and isinstance(result["structuredContent"], dict):
        return result["structuredContent"]
    return json.loads(result["content"][0]["text"])


def _seed_base_folder(base_folder: Path) -> Path:
    log_dir = base_folder / "logs_info_and_settings" / "logs"
    log_dir.mkdir(parents=True)
    log_file = log_dir / "log_2026-12-29T16_00_00ms000_gmt-5.log"
    log_file.write_text(
        "└>> Core boot OK |  SUCCESS |  +0.010s |  freemocap.app.start():10 |  2026-12-29T16:00:00.010 |  PID:1:Main |  TID:1:Main\n"
        "└>> Board missed 2 frames |  WARNING |  +0.200s |  skellycam.cam.read():40 |  2026-12-29T16:00:00.210 |  PID:1:Main |  TID:2:Cam1\n",
        encoding="utf-8",
    )

    rec = base_folder / "recordings" / "core_test_session"
    (rec / "videos" / "synchronized").mkdir(parents=True)
    (rec / "videos" / "synchronized" / "cam_0.mp4").write_bytes(b"mp4")
    (rec / "videos" / "synchronized" / "cam_1.mp4").write_bytes(b"mp4")
    (rec / "core_test_session_calibration.toml").write_text(
        "[metadata]\n"
        "reprojection_error_px = 0.48\n"
        "n_observations_used = 300\n"
        "aligned = true\n"
        '["cam_0"]\nname = "cam_0"\nindex = 0\nsize = [720, 1280]\n'
        "matrix = [[800.0, 0.0, 360.0], [0.0, 800.0, 640.0], [0.0, 0.0, 1.0]]\n"
        "distortions = [0.0, 0.0, 0.0, 0.0, 0.0]\nrotation = [0.0, 0.0, 0.0]\ntranslation = [0.0, 0.0, 0.0]\n"
        '["cam_1"]\nname = "cam_1"\nindex = 1\nsize = [720, 1280]\n'
        "matrix = [[800.0, 0.0, 360.0], [0.0, 800.0, 640.0], [0.0, 0.0, 1.0]]\n"
        "distortions = [0.0, 0.0, 0.0, 0.0, 0.0]\nrotation = [0.0, 0.0, 0.0]\ntranslation = [0.0, 0.0, 0.0]\n",
        encoding="utf-8",
    )
    return log_file


@pytest.mark.asyncio
async def test_core_fastapi_routes_serve_mcp_and_preserve_health(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    base_folder = tmp_path / "freemocap_data"
    log_file = _seed_base_folder(base_folder)
    monkeypatch.setenv("FREEMOCAP_BASE_FOLDER", str(base_folder))
    configure_logging(LogLevels.INFO, use_websocket=False, log_file_path=str(log_file))

    app = FastAPI()
    app.state.port = 53117
    app.state.fatal_error = None
    app.state.mcp_handle = create_mcp_asgi_app(
        CoreMCPRuntimeProvider(app),
        streamable_http_path="/mcp",
    )
    cors(app)
    _register_routes(app)
    add_middleware(app)

    @asynccontextmanager
    async def run_mcp_lifespan():
        async with app.state.mcp_handle.lifespan():
            yield

    headers = {
        "Host": "127.0.0.1:53117",
        "Accept": "application/json, text/event-stream",
        "Content-Type": "application/json",
    }

    async with run_mcp_lifespan():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:53117") as client:
            health_http = await client.get("/health", headers={"Host": "127.0.0.1:53117"})
            assert health_http.status_code == 200
            assert health_http.json()["alive"] is True

            ui_http = await client.get("/mcp/ui", headers={"Host": "127.0.0.1:53117"})
            assert ui_http.status_code == 200
            assert 'data-mcp-endpoint="/mcp"' in ui_http.text

            ui_js = await client.get("/mcp/ui/assets/app.js", headers={"Host": "127.0.0.1:53117"})
            assert ui_js.status_code == 200
            assert "BrowserMCPClient" in ui_js.text

            init_resp = await client.post(
                "/mcp",
                headers=headers,
                json={
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize",
                    "params": {
                        "protocolVersion": "2025-03-26",
                        "capabilities": {},
                        "clientInfo": {"name": "core-pytest", "version": "1.0.0"},
                    },
                },
            )
            assert init_resp.status_code == 200
            session_id = init_resp.headers.get("mcp-session-id")
            assert session_id
            session_headers = {**headers, "mcp-session-id": session_id}

            notif = await client.post(
                "/mcp",
                headers=session_headers,
                json={"jsonrpc": "2.0", "method": "notifications/initialized"},
            )
            assert notif.status_code in (200, 202)

            tools_resp = await client.post(
                "/mcp",
                headers=session_headers,
                json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
            )
            tool_names = {t["name"] for t in _parse_mcp_response(tools_resp)["result"]["tools"]}
            assert {
                "get_server_health",
                "list_logs",
                "read_logs",
                "list_recordings",
                "inspect_recording",
                "search_knowledge",
                "get_node",
                "get_repo_context",
            } <= tool_names

            health_mcp = await client.post(
                "/mcp",
                headers=session_headers,
                json={
                    "jsonrpc": "2.0",
                    "id": 3,
                    "method": "tools/call",
                    "params": {"name": "get_server_health", "arguments": {}},
                },
            )
            health_data = _extract_tool_json(_parse_mcp_response(health_mcp))
            assert health_data["status"] == "ok"
            assert health_data["server_mode"] == "attached"
            assert health_data["freemocap_version"] == freemocap.__version__
            assert health_data["extra"]["port"] == 53117

            rec_mcp = await client.post(
                "/mcp",
                headers=session_headers,
                json={
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "tools/call",
                    "params": {"name": "inspect_recording", "arguments": {"recording_id": "core_test_session"}},
                },
            )
            rec_data = _extract_tool_json(_parse_mcp_response(rec_mcp))
            assert rec_data["exists"] is True
            assert rec_data["calibration"]["quality_assessment"] == "good"

            res_mcp = await client.post(
                "/mcp",
                headers=session_headers,
                json={
                    "jsonrpc": "2.0",
                    "id": 5,
                    "method": "resources/read",
                    "params": {"uri": "freemocap://logs/latest"},
                },
            )
            res_text = _parse_mcp_response(res_mcp)["result"]["contents"][0]["text"]
            assert "Board missed 2 frames" in res_text

            map_mcp = await client.post(
                "/mcp",
                headers=session_headers,
                json={
                    "jsonrpc": "2.0",
                    "id": 50,
                    "method": "resources/read",
                    "params": {"uri": "freemocap://map"},
                },
            )
            assert map_mcp.status_code == 200
            assert "FreeMoCap Polyrepo Architecture Map" in _parse_mcp_response(map_mcp)["result"]["contents"][0]["text"]

            search_mcp = await client.post(
                "/mcp",
                headers=session_headers,
                json={
                    "jsonrpc": "2.0",
                    "id": 51,
                    "method": "tools/call",
                    "params": {"name": "search_knowledge", "arguments": {"query": "calibration", "limit": 3}},
                },
            )
            search_data = _extract_tool_json(_parse_mcp_response(search_mcp))
            assert search_data["available"] is True
            assert search_data["count"] >= 1

            bad_host = await client.post(
                "/mcp",
                headers={**headers, "Host": "evil.example.com"},
                json={"jsonrpc": "2.0", "id": 6, "method": "tools/list", "params": {}},
            )
            assert bad_host.status_code == 421

            bad_origin = await client.post(
                "/mcp",
                headers={**headers, "Origin": "https://evil.example.com"},
                json={"jsonrpc": "2.0", "id": 7, "method": "tools/list", "params": {}},
            )
            assert bad_origin.status_code == 403
