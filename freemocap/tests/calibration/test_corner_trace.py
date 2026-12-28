"""The bitmap of everywhere a camera has seen board corners."""

import numpy as np

from freemocap.core.tasks.calibration.live_capture.corner_trace import CornerTrace


def cells(trace: CornerTrace) -> np.ndarray:
    image = trace.image()
    bits = np.unpackbits(np.frombuffer(image.bits, dtype=np.uint8), count=image.rows * image.columns)
    return bits.reshape(image.rows, image.columns).astype(bool)


def test_every_corner_ever_seen_stays_marked() -> None:
    trace = CornerTrace(image_size=(1280, 720))
    trace.add(np.array([[0.0, 0.0], [639.0, 359.0], [np.nan, np.nan]]))
    trace.add(np.array([[1279.4, 719.4], [np.nan, np.nan], [np.nan, np.nan]]))
    image = trace.image()
    assert (image.cell_px, image.columns, image.rows) == (4, 320, 180)
    assert np.argwhere(cells(trace)).tolist() == [[0, 0], [89, 159], [179, 319]]


def test_corners_found_outside_the_image_are_ignored() -> None:
    trace = CornerTrace(image_size=(720, 1280))
    trace.add(np.array([[-3.0, 10.0], [10.0, 1290.0], [800.0, 10.0]]))
    assert not cells(trace).any()


def test_the_size_on_the_wire_does_not_grow_with_the_camera() -> None:
    sizes = [len(CornerTrace(image_size=size).image().bits) for size in ((640, 480), (1280, 720), (1920, 1080), (3840, 2160))]
    assert max(sizes) <= 320 * 240 / 8


def test_an_unchanged_trace_is_the_same_bytes() -> None:
    trace = CornerTrace(image_size=(1280, 720))
    trace.add(np.array([[100.0, 100.0]]))
    before = trace.image()
    trace.add(np.array([[101.0, 101.0]]))
    assert trace.image() is before
