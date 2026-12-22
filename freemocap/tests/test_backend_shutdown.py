import json
import os
import socket
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


def test_the_backend_exits_while_a_paused_player_holds_a_video_open(tmp_path):
    base = tmp_path / "base"
    base.mkdir()
    (base / "telemetry_config.json").write_text(json.dumps({"telemetry_enabled": False}), encoding="utf-8")
    videos = tmp_path / "recording" / "synchronized_videos"
    videos.mkdir(parents=True)
    # More than the socket buffers hold, so that the server has to wait for the reader.
    (videos / "camera.mp4").write_bytes(bytes(50_000_000))
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]

    url = f"http://127.0.0.1:{port}"
    backend = subprocess.Popen(
        [sys.executable, "-m", "freemocap", "--port", str(port)],
        env={**os.environ, "FREEMOCAP_BASE_FOLDER": str(base)},
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        deadline = time.monotonic() + 60
        while True:
            try:
                urlopen(f"{url}/openapi.json", timeout=2).close()
                break
            except (URLError, TimeoutError):
                assert backend.poll() is None and time.monotonic() < deadline, "The backend did not start"
                time.sleep(0.2)
        with socket.create_connection(("127.0.0.1", port), timeout=10) as player:
            query = urlencode({"recording_parent_directory": tmp_path})
            player.sendall(f"GET /freemocap/recordings/recording/videos/camera.mp4?{query} HTTP/1.1\r\n"
                           f"Host: 127.0.0.1:{port}\r\n\r\n".encode())
            assert player.recv(12) == b"HTTP/1.1 200"
            urlopen(Request(f"{url}/shutdown", method="POST"), timeout=10).close()
            assert backend.wait(timeout=20) == 0
    finally:
        if backend.poll() is None:
            backend.kill()
            backend.wait()
