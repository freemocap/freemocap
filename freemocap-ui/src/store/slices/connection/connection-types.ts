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
    /** Only the calibration board is tracked, whatever the settings say. */
    board_only?: boolean;
    /** The user has set the ground plane for the next calibration. */
    ground_plane_set?: boolean;
}

/** A recording that ends in more than a set of videos. */
export interface CaptureSnapshot {
    kind: string;
    recording_name: string;
    recording_path: string;
    /** Unix seconds by the server's clock. */
    started_at: number;
}

export function isCalibrationCapture(capture: CaptureSnapshot | null | undefined): capture is CaptureSnapshot {
    return capture?.kind === 'calibration';
}

/** The `state` payload of an APP_STATE message. */
export interface AppStateSnapshot {
    camera_groups: Record<string, CameraGroupSnapshot>;
    realtime_pipelines: RealtimePipelineSnapshot[];
    capture?: CaptureSnapshot | null;
}

/** Full APP_STATE websocket message: the server's authoritative observed state,
 * pushed on connect and whenever it changes. */
export interface AppStateMessage {
    mediapipe_unavailable_reason?: string | null;
    /** Unix seconds by the server's clock, when it sent this. */
    timestamp?: number;
    server_pid: number;
    state: AppStateSnapshot;
}

/** The capture the server is recording, with its start by this window's clock. */
export interface ActiveCapture {
    kind: string;
    recordingName: string;
    recordingPath: string;
    startedAtMs: number;
}

/** Connectedness + server identity, all derived from the websocket. */
export interface ConnectionState {
    streamError: string | null;
    serverStartError: string | null;
    isConnected: boolean;
    mediapipeUnavailableReason: string | null;
    serverPid: number | null;
    cameraGroups: CameraGroupSnapshot[];
    realtimePipelines: RealtimePipelineSnapshot[];
    capture: ActiveCapture | null;
}
