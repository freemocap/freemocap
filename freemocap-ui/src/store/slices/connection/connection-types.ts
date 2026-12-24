import type {TrackingPipelines} from '@/types/pipeline-selection';

/** One camera group as reported in the server's pushed APP_STATE snapshot. */
export interface CameraGroupSnapshot {
    backend?: 'python' | 'rust';
    id: string;
    configs: Record<string, unknown>;
    cameras: Record<string, unknown>;
    alive: boolean;
    recording_in_progress: boolean;
    paused: boolean;
}

/** One realtime pipeline in the snapshot (freemocap-only). */
export interface RealtimePipelineSnapshot {
    id: string;
    camera_group_id: string;
    camera_ids: string[];
    alive: boolean;
}

/** The `state` payload of an APP_STATE message. */
export interface AppStateSnapshot {
    camera_groups: Record<string, CameraGroupSnapshot>;
    realtime_pipelines: RealtimePipelineSnapshot[];
}

/** Full APP_STATE websocket message: the server's authoritative observed state,
 * pushed on connect and whenever it changes. */
export interface AppStateMessage {
    mediapipe_unavailable_reason?: string | null;
    tracking_pipelines?: TrackingPipelines;
    server_pid: number;
    state: AppStateSnapshot;
}

/** Connectedness + server identity, all derived from the websocket. */
export interface ConnectionState {
    streamError: string | null;
    serverStartError: string | null;
    isConnected: boolean;
    mediapipeUnavailableReason: string | null;
    /** As the server reads the pipeline files. It stays after a disconnect, so that the menu keeps its labels. */
    trackingPipelines: TrackingPipelines;
    serverPid: number | null;
    cameraGroups: CameraGroupSnapshot[];
    realtimePipelines: RealtimePipelineSnapshot[];
}
