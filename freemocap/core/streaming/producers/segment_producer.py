"""SegmentProducer — the fitted segment model.

Active while a realtime pipeline is live. Fills SEGMENT_ORIGINS,
ROTATIONS_LOCAL / ROTATIONS_WORLD, and SEGMENT_LENGTHS as self-describing
ChannelBlocks.
"""
from __future__ import annotations


import numpy as np

from freemocap.core.skeletons.tracked_skeleton_bundle import TrackedSkeletonBundle  # noqa: TC001 - evaluated by beartype
from freemocap.core.streaming.channel_helpers import assemble_channel_bytes, temporal_status_bytes, TEMPORAL_STATUS_LABELS
from freemocap.core.streaming.message_model import ChannelBlock, ChannelKind
from freemocap.core.streaming.producers.channel_producer import ChannelProducer
from freemocap.core.streaming.producers.producer_contexts import FrameContext, StreamContext  # noqa: TC001 - evaluated by beartype


class SegmentProducer(ChannelProducer):
    def is_active(self, ctx: StreamContext) -> bool:
        return ctx.pipeline_live

    def fill(
        self, frame_ctx: FrameContext, skeleton: TrackedSkeletonBundle
    ) -> list[ChannelBlock]:
        message = frame_ctx.aggregator_output
        if message is None:
            return []
        reconstruction = frame_ctx.reconstruction_for(skeleton)
        segment_names = tuple(skeleton.skeleton.segments)
        origin_positions = reconstruction.segment_origins if reconstruction else {}
        lengths = reconstruction.segment_lengths if reconstruction else {}
        scales_xyz = reconstruction.segment_scales_xyz if reconstruction else {}
        status = reconstruction.segment_status if reconstruction else None
        if status is not None and reconstruction.generated_support:
            # Weighted placement couples segment translations. Conservatively flag
            # all available origins when any input pose was generated or retained.
            values = status.data_values.copy()
            values[values == 1] = 2
            status = status.with_values(values)
        return [
            ChannelBlock(
                kind=ChannelKind.SEGMENT_ORIGINS,
                sample_status=temporal_status_bytes(names=segment_names, status=status),
                status_labels=TEMPORAL_STATUS_LABELS if status is not None else None,
                columns=("x", "y", "z"),
                data=assemble_channel_bytes(names=segment_names, positions=origin_positions, columns=("x", "y", "z")),
            ),
            ChannelBlock(
                kind=ChannelKind.ROTATIONS_LOCAL,
                columns=("w", "x", "y", "z"),
                data=assemble_channel_bytes(
                    names=segment_names,
                    positions=reconstruction.segment_rotations_local if reconstruction else {},
                    columns=("w", "x", "y", "z"),
                ),
            ),
            ChannelBlock(
                kind=ChannelKind.ROTATIONS_WORLD,
                columns=("w", "x", "y", "z"),
                data=assemble_channel_bytes(
                    names=segment_names,
                    positions=reconstruction.segment_rotations_world if reconstruction else {},
                    columns=("w", "x", "y", "z"),
                ),
            ),
            ChannelBlock(
                kind=ChannelKind.SEGMENT_LENGTHS,
                columns=("length_mm",),
                data=assemble_channel_bytes(names=segment_names, positions=lengths, columns=("length_mm",)),
            ),
            ChannelBlock(
                kind=ChannelKind.SEGMENT_SCALES,
                columns=("x", "y", "z"),
                data=assemble_channel_bytes(names=segment_names, positions=scales_xyz, columns=("x", "y", "z")),
            ),
        ]
