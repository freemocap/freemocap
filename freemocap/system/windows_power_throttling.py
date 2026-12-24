import ctypes
import sys

_PROCESS_POWER_THROTTLING = 4
_VERSION = 1
_EXECUTION_SPEED = 1


def refuse_execution_speed_throttling() -> None:
    """Keep this process off Windows' background speed limit (EcoQoS).

    Windows can move a process with no window of its own to the efficiency cores, where tracking and
    reconstruction took twice as long. Child processes do not inherit the setting. An old Windows
    refuses the call, which costs only speed.
    """
    if sys.platform != "win32":
        return
    kernel = ctypes.WinDLL("kernel32")
    kernel.GetCurrentProcess.restype = ctypes.c_void_p
    # PROCESS_POWER_THROTTLING_STATE: version, the policies this process controls, the policies that are on.
    state = (ctypes.c_uint32 * 3)(_VERSION, _EXECUTION_SPEED, 0)
    kernel.SetProcessInformation(
        ctypes.c_void_p(kernel.GetCurrentProcess()), _PROCESS_POWER_THROTTLING, state, ctypes.sizeof(state))
