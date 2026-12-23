import {loadFromStorage, saveToStorage} from '@/store/persistence';
import {DEFAULT_PIPELINE_SELECTION, type PipelineSelection} from '@/types/pipeline-selection';
import type {ExecutionProviderName} from '@/store/slices/mocap';
import type {RealtimePipelineConfig} from './realtime-types';

const KEY = 'realtime.trackingChoices';

interface TrackingChoices {
    trackingPipeline: PipelineSelection | null;
    /** The Execution Provider of the legacy tracker. */
    legacyExecutionProvider: ExecutionProviderName | null;
}

// Only these choices: the rest of the config holds the paths and transforms of one session.
export function saveTrackingChoices(config: RealtimePipelineConfig): void {
    saveToStorage<TrackingChoices>(KEY, {
        trackingPipeline: config.camera_node_config.tracking_pipeline,
        legacyExecutionProvider: config.skeleton_inference_node_config.execution_provider ?? null,
    });
}

export function savedTrackingChoices(defaults: RealtimePipelineConfig): RealtimePipelineConfig {
    const saved = loadFromStorage<TrackingChoices | null>(KEY, null);
    if (!saved) return defaults;
    return {
        ...defaults,
        camera_node_config: {
            ...defaults.camera_node_config,
            tracking_pipeline: saved.trackingPipeline && {...DEFAULT_PIPELINE_SELECTION, ...saved.trackingPipeline},
        },
        skeleton_inference_node_config: {
            ...defaults.skeleton_inference_node_config, execution_provider: saved.legacyExecutionProvider,
        },
    };
}
