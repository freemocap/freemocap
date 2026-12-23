/** The choice of a SkellyTracker pipeline, as the server takes it. `null` in a config selects the legacy tracker. */
export type PipelineName = 'standard' | 'high_res' | 'mediapipe' | 'hands' | 'experimental';

export interface PipelineSelection {
    pipeline: PipelineName;
    /** The key of an execution provider; null is Auto. */
    execution_provider: string | null;
    /** The key of a GPU; null is Auto. */
    device: string | null;
    /** A precision of the model files, for example fp16; null is Auto. */
    precision: string | null;
    confidence_threshold: number;
}

export const DEFAULT_PIPELINE_SELECTION: PipelineSelection = {
    pipeline: 'standard', execution_provider: null, device: null, precision: null, confidence_threshold: 0.5,
};

/** What the server says about each pipeline. It is empty until the server has read the pipeline files. */
export type TrackingPipelines = Partial<Record<string, {name: string; needs_download: boolean}>>;

export interface PipelineOption {value: PipelineName; label: string; needsDownload: boolean; experimental: boolean}

// The labels until the server gives the names of the pipeline files.
const LABELS: Record<PipelineName, string> = {
    standard: 'Standard', high_res: 'High-res', mediapipe: 'MediaPipe', hands: 'Hands only', experimental: 'rfdetr-rtmw-wholebody',
};

export const pipelineLabel = (name: PipelineName, pipelines: TrackingPipelines): string => pipelines[name]?.name ?? LABELS[name] ?? name;

export const pipelineOptions = (pipelines: TrackingPipelines): PipelineOption[] => (Object.keys(LABELS) as PipelineName[]).map(value => ({
    value, label: pipelineLabel(value, pipelines), needsDownload: pipelines[value]?.needs_download ?? false, experimental: value === 'experimental',
}));
