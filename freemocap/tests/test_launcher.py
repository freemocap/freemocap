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
