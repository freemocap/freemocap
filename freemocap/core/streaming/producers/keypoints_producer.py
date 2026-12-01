"""Publish tracker keypoints, mapped observations, and reconstructed model landmarks.

All three are separate channels. Missing positions remain NaN rows.
"""
from __future__ import annotations


from freemocap.core.skeletons.tracked_skeleton_bundle import TrackedSkeletonBundle  # noqa: TC001 - evaluated by beartype
from freemocap.core.streaming.channel_helpers import assemble_channel_bytes, temporal_status_bytes, TEMPORAL_STATUS_LABELS
from freemocap.core.streaming.message_model import ChannelBlock, ChannelKind
from freemocap.core.streaming.producers.channel_producer import ChannelProducer
from freemocap.core.streaming.producers.producer_contexts import FrameContext, StreamContext  # noqa: TC001 - evaluated by beartype


class KeypointsProducer(ChannelProducer):
    def is_active(self, ctx: StreamContext) -> bool:
        return ctx.pipeline_live

    def fill(
        self, frame_ctx: FrameContext, skeleton: TrackedSkeletonBundle
    ) -> list[ChannelBlock]:
        message = frame_ctx.aggregator_output
        if message is None:
            return []
        # Each skeleton's own detector names its keypoints, so a charuco board's corners
        # ride its tracker observation and a pose detector's joints ride the human's.
        tracker_names = tuple(skeleton.tracker_keypoint_names)
        landmark_names = tuple(skeleton.skeleton.landmarks)
        reconstruction = frame_ctx.reconstruction_for(skeleton)
        if frame_ctx.hand is not None:
            hand = frame_ctx.hand
            tracker_blocks = [] if hand.xyz is None else [ChannelBlock(
                kind=ChannelKind.KEYPOINTS_3D, names=next(iter(hand.views.values())).keypoints.names,
                columns=("x", "y", "z"), data=hand.xyz.astype("<f4").tobytes())]
        else:
            tracker_blocks = [ChannelBlock(
                kind=ChannelKind.KEYPOINTS_3D,
                sample_status=temporal_status_bytes(names=tracker_names, status=message.keypoint_status),
                status_labels=TEMPORAL_STATUS_LABELS if message.keypoint_status is not None else None,
                names=tracker_names,
                columns=("x", "y", "z", "reprojection_error"),
                data=assemble_channel_bytes(names=tracker_names, positions=message.keypoints_arrays or {}, columns=("x", "y", "z", "reprojection_error"), unavailable_components=("reprojection_error",)),
            )]
        return [
            *tracker_blocks,
            ChannelBlock(
                kind=ChannelKind.MAPPED_KEYPOINTS_3D,
                columns=("x", "y", "z", "reprojection_error"),
                data=assemble_channel_bytes(
                    names=landmark_names,
                    positions=reconstruction.mapped_keypoints if reconstruction else {},
                    columns=("x", "y", "z", "reprojection_error"), unavailable_components=("reprojection_error",),
                ),
            ),
            ChannelBlock(
                kind=ChannelKind.LANDMARKS_3D,
                columns=("x", "y", "z", "reprojection_error"),
                data=assemble_channel_bytes(
                    names=landmark_names,
                    positions=reconstruction.landmarks if reconstruction else {},
                    columns=("x", "y", "z", "reprojection_error"), unavailable_components=("reprojection_error",),
                ),
            ),
        ]
