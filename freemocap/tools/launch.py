"""Launch FreeMoCap server and UI from this checkout across Windows, macOS, and Linux."""
from __future__ import annotations

import argparse
from collections.abc import Callable, Mapping  # noqa: TC003
import os
from pathlib import Path
import shutil
import subprocess
import sys

LINUX_TERMINALS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("x-terminal-emulator", ("-e",)),
    ("gnome-terminal", ("--",)),
    ("konsole", ("-e",)),
    ("xfce4-terminal", ("-x",)),
    ("kitty", ()),
    ("alacritty", ("-e",)),
    ("wezterm", ("start", "--")),
    ("xterm", ("-e",)),
)


def repo_root() -> Path:
    return Path(__file__).resolve().parents[2]


def build_launch_command(
    root: Path,
    *,
    platform: str = sys.platform,
    which: Callable[[str], str | None] = shutil.which,
    env: Mapping[str, str] = os.environ,
    here: bool = False,
) -> tuple[list[str], bool]:
    """Return (command, detach) for launching FreeMoCap from ``root``.

    ``detach`` is True when spawning a separate GUI terminal process on Linux.
    """
    if platform == "win32":
        script = root / "run_freemocap.cmd"
        if not script.is_file():
            raise FileNotFoundError(f"Launcher script not found: {script}")
        return ["cmd", "/c", str(script)], False

    sh_script = root / "run_freemocap.sh"
    if platform == "darwin" and not here:
        command_script = root / "run_freemocap.command"
        if not command_script.is_file():
            raise FileNotFoundError(f"Launcher script not found: {command_script}")
        return ["open", str(command_script)], False

    if not sh_script.is_file():
        raise FileNotFoundError(f"Launcher script not found: {sh_script}")

    if platform != "darwin" and not here and (env.get("DISPLAY") or env.get("WAYLAND_DISPLAY")):
        for terminal, flags in LINUX_TERMINALS:
            executable = which(terminal)
            if executable:
                return [executable, *flags, "sh", str(sh_script)], True

    return ["sh", str(sh_script)], False


def launch(
    root: Path | None = None,
    *,
    here: bool = False,
    dry_run: bool = False,
) -> int:
    target = (root or repo_root()).resolve()
    command, detach = build_launch_command(target, here=here)
    if dry_run:
        print(" ".join(command))
        return 0
    if detach:
        env = {**os.environ, "FREEMOCAP_IN_TERMINAL": "1"}
        subprocess.Popen(command, cwd=target, env=env, start_new_session=True)
        return 0
    return subprocess.call(command, cwd=target)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--here",
        action="store_true",
        help="Run in the current terminal on macOS/Linux instead of opening a separate terminal window",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print the launch command without starting FreeMoCap",
    )
    args = parser.parse_args(argv)
    try:
        return launch(here=args.here, dry_run=args.dry_run)
    except FileNotFoundError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
