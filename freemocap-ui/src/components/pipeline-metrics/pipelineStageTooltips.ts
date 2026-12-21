import {sourceKeyOf} from '@/services/server/server-helpers/pipeline-timing-store';
import type {StoredPipelineTaskEvent} from '@/services/server/server-helpers/pipeline-timing-types';

const STAGES: Record<string, string> = {
    'skeleton_inference:frame_read': "Time to read every camera's image of the frame from shared memory.",
    'skeleton_inference:predict_batch': "Time that FreeMoCap waits for one tracking call on every camera's image of the frame, including the hand-off to the inference service.",
    'skeleton_inference:pipeline.run': "One full call of the SkellyTracker pipeline. It does not include FreeMoCap's conversion of the results.",
    'camera:total_camera_node': "All detection work of one camera's own worker for the frame.",
    'camera:skeleton_detection': "Time to track the person in one camera's image.",
    'camera:charuco_detection': "Time to find the ChArUco board in one camera's image. It skips some frames while no board is in view.",
    'video_read:graph.camera_batch_wait': 'Time that tracking waits for the next frame of every video.',
};

/** Each node of a pipeline has these spans; the node names differ for each pipeline. */
const SPANS: Record<string, string> = {
    preprocess: 'Prepares the input of this model: resize, crop and batch.',
    inference: 'Runs this model on the execution provider.',
    postprocess: 'Turns the output of this model into boxes or keypoints.',
    run: 'One run of this step, for example box choice or smoothing. For MediaPipe it is the full model call.',
};

export function stageDescription(event: Pick<StoredPipelineTaskEvent, 'nodeKind' | 'stage'>): string {
    return STAGES[sourceKeyOf({node_kind: event.nodeKind, camera_id: null, stage: event.stage})]
        ?? SPANS[event.stage.slice(event.stage.lastIndexOf('.') + 1)]
        ?? 'No description is available for this stage.';
}
