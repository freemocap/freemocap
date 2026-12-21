"""Regression tests for pytest session cleanup in conftest.py."""

import gc
import multiprocessing.queues
import weakref

from freemocap.tests.conftest import pytest_sessionfinish


class _Referent:
    pass


class _DummyQueue(multiprocessing.queues.Queue):
    def __init__(self) -> None:
        self.cancelled = False

    def cancel_join_thread(self) -> None:
        self.cancelled = True


def test_pytest_sessionfinish_ignores_dead_weakref_proxies(monkeypatch) -> None:
    target = _Referent()
    dead_proxy = weakref.proxy(target)
    del target
    gc.collect()

    queue = _DummyQueue()
    monkeypatch.setattr(gc, "get_objects", lambda: [dead_proxy, queue])

    pytest_sessionfinish(session=None, exitstatus=0)

    assert queue.cancelled is True
