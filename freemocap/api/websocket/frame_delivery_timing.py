"""Bounded, periodic measurements of live frame delivery."""

import logging
import time
from collections import deque
from dataclasses import dataclass, field
from statistics import mean

import psutil

logger = logging.getLogger(__name__)

REPORT_INTERVAL_SECONDS: float = 30.0
_PROCESS = psutil.Process()


@dataclass(frozen=True, slots=True)
class FrameDeliverySample:
    source_seconds: float
    composition_seconds: float
    encoding_seconds: float
    send_seconds: float
    payload_bytes: int
    is_live: bool = False
    camera_count: int = 0
    instance_count: int = 0
    reprojection_error_px: float | None = None


@dataclass(slots=True)
class FrameDeliveryTiming:
    connection_id: str
    report_interval_seconds: float = REPORT_INTERVAL_SECONDS
    samples: deque[FrameDeliverySample] = field(default_factory=lambda: deque(maxlen=1000))
    started_at: float = field(default_factory=time.perf_counter)
    delivered: int = 0

    def record(self, sample: FrameDeliverySample) -> None:
        self.samples.append(sample)
        self.delivered += 1
        now = time.perf_counter()
        elapsed = now - self.started_at
        if elapsed < self.report_interval_seconds:
            return
        latest = self.samples[-1]
        mode = "live" if latest.is_live else "preview"
        reproj_vals = [
            item.reprojection_error_px
            for item in self.samples
            if item.reprojection_error_px is not None
        ]
        reproj_part = f" | reproj={mean(reproj_vals):.1f}px" if reproj_vals else ""
        rss_mib = _PROCESS.memory_info().rss / (1024 * 1024)
        logger.info(
            "Live [%s]: %.1f fps (%s, %d cams, %d inst) | ms: wait=%.1f compose=%.1f "
            "encode=%.1f send=%.1f | payload=%.1f KiB%s | rss=%.0f MiB",
            self.connection_id[:8],
            self.delivered / elapsed,
            mode,
            latest.camera_count,
            latest.instance_count,
            mean(item.source_seconds for item in self.samples) * 1000,
            mean(item.composition_seconds for item in self.samples) * 1000,
            mean(item.encoding_seconds for item in self.samples) * 1000,
            mean(item.send_seconds for item in self.samples) * 1000,
            mean(item.payload_bytes for item in self.samples) / 1024,
            reproj_part,
            rss_mib,
        )
        self.samples.clear()
        self.started_at = now
        self.delivered = 0
