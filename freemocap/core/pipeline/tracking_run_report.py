"""What the metrics window can read of a posthoc tracking run while it runs."""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field

from freemocap.core.pipeline.inference_service import InferenceService  # noqa: TC001 - evaluated by beartype

# A tracked frame gives about one record for each node span: some hundreds of frames.
MAX_TIMING_RECORDS = 4096


@dataclass
class TrackingRunReport:
    pipeline_id: str
    timing_enabled: bool = False
    timing_records: deque = field(default_factory=lambda: deque(maxlen=MAX_TIMING_RECORDS))
    """Filled on the threads of the run and emptied by the timing relay. With no reader, the oldest records go."""
    inference_service: InferenceService | None = None
    """The run's own service, from the start of its tracking."""
