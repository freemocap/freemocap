"""Backend framerate must report true camera capture/recording rate even when display skips frames."""
from unittest.mock import AsyncMock
from types import SimpleNamespace

import pytest
import cbor2

from freemocap.api.websocket import websocket_server
from freemocap.api.websocket.websocket_server import WebsocketServer


def _make_server() -> WebsocketServer:
    server = WebsocketServer.__new__(WebsocketServer)
    server._server_framerate_calculators = {}
    server._display_framerate_trackers = {}
    server._last_framerate_send_time = 0.0
    server._serializer = type('Serializer', (), {'send_message': AsyncMock()})()
    return server


@pytest.mark.asyncio
@pytest.mark.parametrize('capture_step', [1, 2, 4])
async def test_skipped_display_frames_preserve_true_capture_rate(monkeypatch, capture_step):
    server = _make_server()
    capture_fps = 30.0
    capture_period_ns = 1_000_000_000 / capture_fps
    current_ns = 1_000_000_000.0
    monkeypatch.setattr(websocket_server, 'time', SimpleNamespace(
        perf_counter_ns=lambda: round(current_ns), perf_counter=lambda: current_ns / 1e9))

    for delivered_index in range(5):
        capture_index = delivered_index * capture_step
        server._record_framerate(
            camera_group_id='cameras',
            frame_number=capture_index,
            capture_timestamp_ns=current_ns,
        )
        current_ns += capture_step * capture_period_ns

    await server._send_framerate_updates()
    message = cbor2.loads(server._serializer.send_message.call_args.args[0])
    assert message['backend_framerate']['framerate_source'] == 'Recording'
    assert message['backend_framerate']['mean_frames_per_second'] == pytest.approx(capture_fps)
    assert message['frontend_framerate']['framerate_source'] == 'Display'
    assert message['frontend_framerate']['mean_frames_per_second'] == pytest.approx(capture_fps / capture_step)


@pytest.mark.asyncio
async def test_camera_stall_is_reflected_across_publish_window(monkeypatch):
    server = _make_server()
    current_ns = 1_000_000_000.0
    monkeypatch.setattr(websocket_server, 'time', SimpleNamespace(
        perf_counter_ns=lambda: round(current_ns), perf_counter=lambda: current_ns / 1e9))

    # 30 fps capture delivered at 15 fps (every 2nd frame)
    for delivered_index in range(5):
        server._record_framerate(
            camera_group_id='cameras',
            frame_number=delivered_index * 2,
            capture_timestamp_ns=current_ns,
        )
        current_ns += 2 * (1_000_000_000 / 30.0)
    await server._send_framerate_updates()
    assert server._serializer.send_message.await_count == 1

    # Simulate a 1-second camera stall where only 2 capture frames arrive over 1 second
    current_ns += 1_000_000_000.0
    server._record_framerate(
        camera_group_id='cameras',
        frame_number=10,
        capture_timestamp_ns=current_ns,
    )
    await server._send_framerate_updates()
    assert server._serializer.send_message.await_count == 2
    message = cbor2.loads(server._serializer.send_message.call_args.args[0])
    assert message['backend_framerate']['mean_frames_per_second'] < 5.0
