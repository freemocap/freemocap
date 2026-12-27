import type {PipelineTaskCategory, StoredPipelineTaskEvent} from '@/services/server/server-helpers/pipeline-timing-types';

const CAMERA = 'camera';
const CAMERA_TOTAL_STAGE = 'total_camera_node';
const SKELETON_INFERENCE = 'skeleton_inference';
/** A posthoc run's wait for the frame of every camera. */
const VIDEO_READ = 'video_read';
export const PIPELINE_RUN_STAGE = 'pipeline.run';

type EventShape = Pick<StoredPipelineTaskEvent, 'nodeKind' | 'stage'>;

/** skellytracker names its spans `<node_id>.<span>` (person.inference, crop.run) and `pipeline.run`. */
export function isTrackerSpan(event: EventShape): boolean {
    return event.nodeKind === SKELETON_INFERENCE && event.stage.includes('.');
}

export function classifyTaskCategory(event: Pick<StoredPipelineTaskEvent, 'nodeKind'>): PipelineTaskCategory {
    if (event.nodeKind === CAMERA || event.nodeKind === VIDEO_READ) return 'capture';
    if (event.nodeKind === SKELETON_INFERENCE) return 'tracking';
    return 'other';
}

export const CATEGORY_COLORS: Record<PipelineTaskCategory, string> = {
    capture: 'var(--color-success-muted)',
    tracking: 'var(--color-warning-text)',
    other: 'var(--color-text-muted)',
};

/** Labels of freemocap's stages; a tracker span keeps its own `<node_id>.<span>` name. */
export const PRETTY_STAGE_LABELS: Record<string, string> = {
    'skeleton_inference:frame_read': 'Frame read',
    'skeleton_inference:predict_batch': 'Tracking (all cameras)',
    'skeleton_inference:pipeline.run': 'Tracker run (pipeline.run)',
    'camera:total_camera_node': 'Camera work (total)',
    'camera:skeleton_detection': 'Person tracking',
    'camera:charuco_detection': 'ChArUco detection',
    'video_read:graph.camera_batch_wait': 'Video read (all cameras)',
};

/** freemocap's skeleton stages in processing order; node spans follow `pipeline.run` in the order they ran. */
export const SKELETON_INFERENCE_STAGE_ORDER: readonly string[] = ['frame_read', 'predict_batch', PIPELINE_RUN_STAGE];

/** Rows nest: a detection inside its camera's total, `pipeline.run` inside `predict_batch`, other tracker spans inside `pipeline.run`. */
export function timelineIndent(event: EventShape): number {
    if (event.nodeKind === CAMERA) return event.stage === CAMERA_TOTAL_STAGE ? 0 : 1;
    if (event.stage === PIPELINE_RUN_STAGE) return 1;
    return isTrackerSpan(event) ? 2 : 0;
}

/** Order key of a stage: capture first, then the skeleton stages in processing order. */
export function stageOrdinal(event: EventShape): number {
    const category = classifyTaskCategory(event);
    if (category !== 'tracking') return category === 'capture' ? 0 : 100;
    const index = SKELETON_INFERENCE_STAGE_ORDER.indexOf(event.stage);
    return 10 + (index === -1 ? SKELETON_INFERENCE_STAGE_ORDER.length : index);
}

export function stageLabel(sourceKey: string, stage: string, cameraId: string | null): string {
    const normalized = cameraId ? sourceKey.replace(`:${cameraId}:`, ':') : sourceKey;
    const label = PRETTY_STAGE_LABELS[normalized] ?? stage;
    return cameraId ? `${cameraId} · ${label}` : label;
}

export function taskLabel(event: StoredPipelineTaskEvent): string {
    const base = stageLabel(event.sourceKey, event.stage, event.cameraId);
    return event.frameNumber != null ? `F${event.frameNumber} · ${base}` : base;
}

/**
 * Parents of each event. The server links each tracker span to its frame's `pipeline.run`; freemocap's stages
 * carry no parents: `pipeline.run` runs inside its frame's `predict_batch`, that follows `frame_read`, and a
 * detection of a camera runs inside the total of that camera.
 */
export function linkParents(events: readonly StoredPipelineTaskEvent[]): StoredPipelineTaskEvent[] {
    const key = (event: StoredPipelineTaskEvent, stage: string) => `${event.frameNumber}:${event.nodeKind}:${event.cameraId ?? ''}:${stage}`;
    const taskOf = new Map(events.map(event => [key(event, event.stage), event.taskId]));
    const implied = (event: StoredPipelineTaskEvent): string | undefined => {
        if (event.nodeKind === CAMERA) return event.stage === CAMERA_TOTAL_STAGE ? undefined : CAMERA_TOTAL_STAGE;
        return event.stage === PIPELINE_RUN_STAGE ? 'predict_batch' : event.stage === 'predict_batch' ? 'frame_read' : undefined;
    };
    return events.map(event => {
        const stage = implied(event);
        const parent = event.parentTaskIds.length === 0 && stage ? taskOf.get(key(event, stage)) : undefined;
        return parent ? {...event, parentTaskIds: [parent]} : event;
    });
}

export function compareTimelineRows(a: StoredPipelineTaskEvent, b: StoredPipelineTaskEvent): number {
    const frameA = a.frameNumber ?? Number.MAX_SAFE_INTEGER;
    const frameB = b.frameNumber ?? Number.MAX_SAFE_INTEGER;
    if (frameA !== frameB) return frameA - frameB;
    if (a.startMs !== b.startMs) return a.startMs - b.startMs;
    return a.taskId.localeCompare(b.taskId);
}

/** Place parents above children while keeping compareTimelineRows order among siblings. */
export function orderTasksParentsBeforeChildren(events: readonly StoredPipelineTaskEvent[]): StoredPipelineTaskEvent[] {
    const byId = new Map(events.map(event => [event.taskId, event]));
    const childrenByParent = new Map<string, StoredPipelineTaskEvent[]>();
    const roots: StoredPipelineTaskEvent[] = [];
    for (const event of events) {
        const parent = event.parentTaskIds.find(id => byId.has(id) && id !== event.taskId);
        if (parent) childrenByParent.set(parent, [...(childrenByParent.get(parent) ?? []), event]);
        else roots.push(event);
    }
    const ordered: StoredPipelineTaskEvent[] = [];
    const seen = new Set<string>();
    const visit = (event: StoredPipelineTaskEvent) => {
        if (seen.has(event.taskId)) return;
        seen.add(event.taskId);
        ordered.push(event);
        for (const child of (childrenByParent.get(event.taskId) ?? []).sort(compareTimelineRows)) visit(child);
    };
    roots.sort(compareTimelineRows).forEach(visit);
    // A parent cycle leaves events unvisited; show them rather than drop them.
    events.filter(event => !seen.has(event.taskId)).sort(compareTimelineRows).forEach(visit);
    return ordered;
}
