"""FrameRelay — the single frame-message send loop.

Owns the conversion from a per-frame FrameContext to a self-describing
FrameMessage (via the message composition) and its CBOR serialization through
the SendSerializer. It is the ONE consumer of the pipeline's aggregator output;
the camera images ride the frame message's image field.

Flow control is newest-wins: the frame source returns the freshest context
available (or None when nothing new). There is no ack window — a slow client
sees fewer, newer frames.

The frame source is an awaitable the supervisor injects (wait_for_frame), so
the relay is testable against a synthetic queue while the real supervisor wires
it to the app's aggregator + camera payloads.
"""
from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import replace
from collections.abc import Awaitable, Callable

from freemocap.api.websocket.send_serializer import SendSerializer  # noqa: TC001
from freemocap.api.websocket.frame_delivery_timing import FrameDeliverySample, FrameDeliveryTiming
from freemocap.core.streaming.message_composer import MessageComposition  # noqa: TC001
from freemocap.core.streaming.message_model import encode_message
from freemocap.core.streaming.producers.producer_contexts import FrameContext  # noqa: TC001

logger = logging.getLogger(__name__)

FrameSource = Callable[[], Awaitable[FrameContext | None]]


class FrameRelay:
    """Compose + serialize the frame-message path, newest-wins."""

    def __init__(
        self,
        *,
        serializer: SendSerializer,
        source: FrameSource,
        should_continue: Callable[[], bool],
        connection_id: str,
        on_frame_sent: Callable[[FrameContext], None] | None = None,
    ):
        self._serializer = serializer
        self._source = source
        self._should_continue = should_continue
        self._composition: MessageComposition | None = None
        self._last_sent_frame_number: int = -1
        self._timing = FrameDeliveryTiming(connection_id=connection_id)
        self._source_seconds = 0.0
        self._on_frame_sent = on_frame_sent

    async def run(self) -> None:
        """Relay frames until the supervisor's should_continue goes False."""
        while self._should_continue():
            started = time.perf_counter()
            frame_ctx = await self._source()
            self._source_seconds += time.perf_counter() - started
            if frame_ctx is None:
                await asyncio.sleep(0.01)
                continue
            await self._send_frame(frame_ctx)

    async def _send_frame(self, frame_ctx: FrameContext) -> None:
        if self._composition is None:
            return
        started = time.perf_counter()
        message = self._composition.compose_frame_message(frame_ctx)
        composed = time.perf_counter()
        payload = encode_message(message)
        encoded = time.perf_counter()
        if not await self._serializer.send_message(payload):
            return
        if self._on_frame_sent is not None:
            self._on_frame_sent(frame_ctx)
        sent = time.perf_counter()
        self._timing.record(FrameDeliverySample(
            source_seconds=self._source_seconds,
            composition_seconds=composed - started,
            encoding_seconds=encoded - composed,
            send_seconds=sent - encoded,
            payload_bytes=len(payload),
            is_live=frame_ctx.aggregator_output is not None,
            camera_count=len(message.cameras),
            instance_count=len(message.instances),
            reprojection_error_px=(
                frame_ctx.calibration_check.reprojection_error_px
                if frame_ctx.calibration_check is not None
                else None
            ),
        ))
        self._source_seconds = 0.0
        self._last_sent_frame_number = frame_ctx.frame_number

    def set_composition(self, composition: MessageComposition) -> None:
        """Swap in a rebuilt composition (data-model change)."""
        sequence = 0 if self._composition is None else self._composition.model_sequence + 1
        self._composition = replace(composition, model_sequence=sequence)

    @property
    def composition(self) -> MessageComposition | None:
        return self._composition

    @property
    def last_sent_frame_number(self) -> int:
        return self._last_sent_frame_number
