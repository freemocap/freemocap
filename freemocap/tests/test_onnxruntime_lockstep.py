"""FreeMoCap takes ONNX Runtime from SkellyTracker. An own dependency or override must not lock another version."""
import tomllib
from pathlib import Path

from skellytracker.core.eps import load_catalog


def test_the_lock_holds_the_onnxruntime_of_skellytracker() -> None:
    core = load_catalog().data["ort_core"]
    lock = tomllib.loads((Path(__file__).resolve().parents[2] / "uv.lock").read_text(encoding="utf-8"))
    locked = {(package["name"], package["version"]) for package in lock["package"] if package["name"].startswith("onnxruntime")}
    assert locked == {(row["package"], row["version"]) for row in (core, core["windows"])}, (
        "FreeMoCap and SkellyTracker lock different ONNX Runtime versions: change the version in SkellyTracker "
        "(the skill change-ep-versions), then run `uv lock` here"
    )
