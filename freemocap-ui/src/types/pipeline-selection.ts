/** The choice of a SkellyTracker pipeline, as the server takes it. `null` in a config selects the legacy tracker. */
export type PipelineName = 'standard' | 'high_res' | 'mediapipe' | 'hands' | 'experimental';

export interface PipelineSelection {
    pipeline: PipelineName;
    /** The key of an execution provider; null is Auto. */
    execution_provider: string | null;
    /** The key of a GPU; null is Auto. */
    device: string | null;
    confidence_threshold: number;
}

export const DEFAULT_PIPELINE_SELECTION: PipelineSelection = {
    pipeline: 'standard', execution_provider: null, device: null, confidence_threshold: 0.5,
};

export const PIPELINE_OPTIONS: {label: string; value: PipelineName}[] = [
    {label: 'Standard', value: 'standard'},
    {label: 'High-res', value: 'high_res'},
    {label: 'MediaPipe', value: 'mediapipe'},
    {label: 'Hands only', value: 'hands'},
    {label: 'Experimental', value: 'experimental'},
];

export const pipelineLabel = (name: PipelineName): string =>
    PIPELINE_OPTIONS.find(option => option.value === name)?.label ?? name;
