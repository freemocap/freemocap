import ctypes
import multiprocessing
import sys

import pytest

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Only Windows throttles by process")


def _throttling_state(connection) -> None:
    import freemocap  # noqa: F401 - the import sets the state
    state = (ctypes.c_uint32 * 3)(1, 0, 0)
    kernel = ctypes.WinDLL("kernel32")
    kernel.GetCurrentProcess.restype = ctypes.c_void_p
    ok = kernel.GetProcessInformation(ctypes.c_void_p(kernel.GetCurrentProcess()), 4, state, ctypes.sizeof(state))
    connection.send((bool(ok), *state))


def test_a_spawned_worker_refuses_execution_speed_throttling():
    parent, child = multiprocessing.Pipe()
    worker = multiprocessing.get_context("spawn").Process(target=_throttling_state, args=(child,))
    worker.start()
    try:
        assert parent.poll(60)
        # Version 1; execution speed is controlled by the process, and off.
        assert parent.recv() == (True, 1, 1, 0)
    finally:
        worker.join(10)
