from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from freemocap.tools import launch

if TYPE_CHECKING:
    from pathlib import Path


def test_repo_launcher_files_exist_with_expected_line_endings() -> None:
    root = launch.repo_root()
    for name in ("run_freemocap.sh", "run_freemocap.command"):
        path = root / name
        assert path.is_file(), f"Missing {path}"
        data = path.read_bytes()
        assert b"\r\n" not in data, f"{name} must use LF line endings"
        assert data.startswith(b"#!/bin/sh\n")

    cmd_path = root / "run_freemocap.cmd"
    assert cmd_path.is_file()
    cmd_text = cmd_path.read_text(encoding="utf-8")
    assert "wt -w new" in cmd_text
    assert 'start "FreeMoCap Server"' in cmd_text
    assert "uv run --frozen" in cmd_text
    assert "exit /b %code%" in cmd_text

    sh_text = (root / "run_freemocap.sh").read_text(encoding="utf-8")
    assert "uv run --frozen" in sh_text


def test_build_launch_command_windows() -> None:
    root = launch.repo_root()
    command, detach = launch.build_launch_command(root, platform="win32")
    assert command == ["cmd", "/c", str(root / "run_freemocap.cmd")]
    assert detach is False


def test_build_launch_command_macos_dedicated_and_here() -> None:
    root = launch.repo_root()
    command, detach = launch.build_launch_command(root, platform="darwin")
    assert command == ["open", str(root / "run_freemocap.command")]
    assert detach is False

    here_command, here_detach = launch.build_launch_command(root, platform="darwin", here=True)
    assert here_command == ["sh", str(root / "run_freemocap.sh")]
    assert here_detach is False


def test_build_launch_command_linux_gui_terminal_and_headless_fallback() -> None:
    root = launch.repo_root()
    sh_path = str(root / "run_freemocap.sh")

    command, detach = launch.build_launch_command(
        root,
        platform="linux",
        which=lambda name: "/usr/bin/gnome-terminal" if name == "gnome-terminal" else None,
        env={"DISPLAY": ":0"},
    )
    assert command == ["/usr/bin/gnome-terminal", "--", "sh", sh_path]
    assert detach is True

    headless_command, headless_detach = launch.build_launch_command(
        root,
        platform="linux",
        which=lambda name: "/usr/bin/gnome-terminal",
        env={},
    )
    assert headless_command == ["sh", sh_path]
    assert headless_detach is False

    here_command, here_detach = launch.build_launch_command(
        root,
        platform="linux",
        which=lambda name: "/usr/bin/gnome-terminal",
        env={"WAYLAND_DISPLAY": "wayland-0"},
        here=True,
    )
    assert here_command == ["sh", sh_path]
    assert here_detach is False


def test_build_launch_command_raises_when_script_missing(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        launch.build_launch_command(tmp_path, platform="win32")
    with pytest.raises(FileNotFoundError):
        launch.build_launch_command(tmp_path, platform="darwin")
    with pytest.raises(FileNotFoundError):
        launch.build_launch_command(tmp_path, platform="linux")


def test_main_dry_run_prints_command(capsys: pytest.CaptureFixture[str]) -> None:
    assert launch.main(["--dry-run"]) == 0
    output = capsys.readouterr().out.strip()
    assert "run_freemocap" in output


def test_windows_launcher_preserves_server_failure_and_fails_window_fast(tmp_path: Path) -> None:
    import os
    import shutil
    import subprocess
    import sys

    if sys.platform != "win32":
        pytest.skip("Windows batch launcher behavior")

    stub_bin = tmp_path / "bin"
    stub_bin.mkdir()
    (stub_bin / "uv.cmd").write_text("@echo off\r\necho simulated uv error 1>&2\r\nexit /b 2\r\n", encoding="utf-8")

    # Copy run_freemocap.cmd into an isolated fake repo with freemocap-ui so :window can run safely.
    fake_repo = tmp_path / "repo"
    fake_ui = fake_repo / "freemocap-ui"
    (fake_ui / "node_modules").mkdir(parents=True)
    (fake_ui / "package-lock.json").write_text("{}", encoding="utf-8")
    (fake_ui / "node_modules" / ".package-lock.json").write_text("{}", encoding="utf-8")
    launcher = fake_repo / "run_freemocap.cmd"
    shutil.copyfile(launch.repo_root() / "run_freemocap.cmd", launcher)

    status_file = tmp_path / "server.exit"
    env = {**os.environ, "PATH": f"{stub_bin};{os.environ['PATH']}"}

    server_result = subprocess.run(
        ["cmd", "/c", str(launcher), "server", str(status_file)],
        cwd=fake_repo,
        env=env,
        input="\r\n",
        text=True,
        capture_output=True,
        timeout=15,
    )
    assert server_result.returncode == 2
    assert "simulated uv error" in server_result.stderr
    assert "FreeMoCap server exited with code 2." in server_result.stdout
    assert status_file.read_text(encoding="utf-8").strip() == "2"

    window_result = subprocess.run(
        ["cmd", "/c", str(launcher), "window", str(status_file)],
        cwd=fake_repo,
        env=env,
        input="\r\n",
        text=True,
        capture_output=True,
        timeout=15,
    )
    assert window_result.returncode == 1
    assert "FreeMoCap server exited before becoming ready (exit code 2)." in window_result.stdout
    assert not status_file.exists()
