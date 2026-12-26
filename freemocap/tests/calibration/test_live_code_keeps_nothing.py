"""beartype wraps a nested function with type hints anew on every call and never lets it go, with all that it refers to.

In code that runs for every frame, or every second, that is a memory leak of gigabytes per hour.
"""

import ast
import gc
from pathlib import Path

import pytest

from freemocap.core.tasks import calibration
from freemocap.core.tasks.calibration.live_check.camera_turns import SharedPoints
from freemocap.core.tasks.calibration.live_check.live_check import measure
from freemocap.tests.calibration.test_camera_turns import cameras_around, seen_by
from freemocap.tests.calibration.test_live_check import by_id, frames_of, one_turned

FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)


@pytest.mark.parametrize("package", ["live_capture", "live_check"])
def test_code_that_runs_while_live_has_no_nested_functions(package: str) -> None:
    paths = sorted((Path(calibration.__path__[0]) / package).glob("*.py"))
    assert len(paths) > 2
    nested = [
        f"{path.name}:{inner.lineno} {inner.name}" for path in paths for outer in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(outer, FUNCTIONS) for inner in ast.walk(outer) if inner is not outer and isinstance(inner, FUNCTIONS)
    ]
    assert nested == []


def test_a_measurement_leaves_nothing_behind() -> None:
    cameras = cameras_around(3)
    found = measure(cameras=by_id(cameras), minimum_visibility=0.5,
                    frames=frames_of(cameras, seen_by(one_turned(cameras, 1, right=3.0))))
    assert found.is_high
    gc.collect()
    assert not any(type(kept) is SharedPoints for kept in gc.get_objects())
