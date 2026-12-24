"""The texts for an execution provider (EP) that SkellyTracker stopped on this computer after a failure.

`row` is a `PackStatus` of `skellytracker.core.eps.status()`. The legacy tracker does not obey a failed test, so nothing here is for it.
"""
from typing import Any

FAILED_TESTS = {
    "wrong-results": "gave wrong results in a test",
    "trial-crashed": "crashed in a test",
    "trial-timed-out": "did not finish a test",
    "trial-error": "could not run a test",
}
OTHER_FAILURES = ("unclean-exits", "quick-check-failed")


def provider_row(key: str) -> Any | None:
    """SkellyTracker's status of an EP, or None for an unknown key."""
    from skellytracker.core import eps
    return next((row for row in eps.status().eps if row.key == key), None)


def _check(row: Any, device: str | None = None) -> Any | None:
    """A stop is for one graphics card: `row.usable` is still true while another card can run the EP. No `device` is the default card."""
    return next((check for check in row.checks if device in (None, check.device_key)), None)


def stop_message(row: Any, device: str | None = None) -> str | None:
    """Why the EP is stopped on its graphics card, or None when no failure stops it."""
    check = _check(row, device)
    if check is None or check.reason_code not in (*FAILED_TESTS, *OTHER_FAILURES):
        return None
    failure = f"{FAILED_TESTS[check.reason_code]} on" if check.reason_code in FAILED_TESTS else "failed on"
    return f"{row.label} {failure} {f'{check.name}, so it is stopped there' if row.usable else 'this computer, so it is stopped'}."


def allowed_message(row: Any) -> str | None:
    """The warning for an EP that the user allowed after a failed test."""
    check = _check(row)
    if row.failed_trial is None or check is None or not check.usable:
        return None
    return f"{row.label} failed a test on this computer, and you chose to use it anyway. Tracking results may be wrong."


def can_check_again(row: Any) -> bool:
    """Only a failed test ends with a new test. After two crashes of the app, a passed test keeps the stop."""
    check = _check(row)
    return allowed_message(row) is not None or (check is not None and check.reason_code in FAILED_TESTS)


def instead_message(row: Any) -> str:
    """What tracking uses in the place of a stopped EP. `row` is the EP that Auto selects."""
    return "Tracking uses the CPU, which is slower but accurate." if row.key == "cpu" else f"Tracking uses {row.label}."


def stopped_before(recommendation: Any) -> str | None:
    """The key of the EP that Auto would select if a failure did not stop it."""
    return next((candidate.ep_key for candidate in recommendation.skipped if candidate.failed_locally), None)
