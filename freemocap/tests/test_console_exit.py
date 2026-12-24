"""The `freemocap` command ends after the shutdown of the server, also when a multiprocessing queue still holds messages
that no process reads. `python -m freemocap` uses the same function."""
import subprocess
import sys
import tomllib
from pathlib import Path

SCRIPT = """
import multiprocessing
import freemocap.__main__ as entry

def run_main():
    global queue
    queue = multiprocessing.Queue()
    for _ in range(50):
        queue.put(b"x" * 100_000)

entry.run_main = run_main
{call}
"""


def _run(call: str, timeout: float) -> int:
    return subprocess.run([sys.executable, "-c", SCRIPT.format(call=call)], timeout=timeout, capture_output=True).returncode


def test_the_command_ends_with_unread_messages_in_a_queue():
    assert _run("entry.console_main()", timeout=60) == 0


def test_the_installed_command_calls_this_function():
    pyproject = tomllib.loads((Path(__file__).parents[2] / "pyproject.toml").read_text(encoding="utf-8"))
    assert pyproject["project"]["scripts"]["freemocap"] == "freemocap.__main__:console_main"
