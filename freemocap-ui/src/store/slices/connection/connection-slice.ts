import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import { AppStateMessage, ConnectionState } from './connection-types';

/** Set when the action is made, since a reducer must not read the clock. */
interface ReceivedMeta { receivedAtMs: number }

const initialState: ConnectionState = {
    streamError: null,
    serverStartError: null,
    isConnected: false,
    serverPid: null,
    mediapipeUnavailableReason: null,
    cameraGroups: [],
    realtimePipelines: [],
    capture: null,
};

export const connectionSlice = createSlice({
    name: 'connection',
    initialState,
    reducers: {
        streamErrorReceived: (state, action: PayloadAction<string>) => {
            state.streamError = action.payload;
        },
        streamErrorCleared: (state) => {
            state.streamError = null;
        },
        serverStartErrorReceived: (state, action: PayloadAction<string>) => {
            state.serverStartError = action.payload;
        },
        serverStartErrorCleared: (state) => {
            state.serverStartError = null;
        },
        // WebSocket open/closed is the single source of truth for "connected".
        wsConnectionChanged: (state, action: PayloadAction<boolean>) => {
            state.isConnected = action.payload;
            if (action.payload) {
                state.serverStartError = null;
            }
        },
        // Authoritative server-state snapshot, pushed on connect and on change.
        // The cameras and realtime slices also listen for this to reconcile.
        serverStateReceived: {
            prepare: (payload: AppStateMessage) => ({payload, meta: {receivedAtMs: Date.now()}}),
            reducer: (state, action: PayloadAction<AppStateMessage, string, ReceivedMeta>) => {
                const {payload, meta} = action, {capture} = payload.state;
                state.serverPid = payload.server_pid;
                state.mediapipeUnavailableReason = payload.mediapipe_unavailable_reason ?? null;
                state.cameraGroups = Object.values(payload.state.camera_groups);
                state.realtimePipelines = payload.state.realtime_pipelines ?? [];
                if (!capture) state.capture = null;
                else if (state.capture?.recordingPath !== capture.recording_path) {
                    const recordedFor = (payload.timestamp ?? capture.started_at) - capture.started_at;
                    state.capture = {
                        kind: capture.kind, recordingName: capture.recording_name, recordingPath: capture.recording_path,
                        startedAtMs: meta.receivedAtMs - Math.max(0, recordedFor) * 1000,
                    };
                }
            },
        },
        // WebSocket dropped — clear server-derived state so nothing goes stale.
        serverDisconnected: (state) => {
            state.isConnected = false;
            state.serverPid = null;
            state.mediapipeUnavailableReason = null;
            state.cameraGroups = [];
            state.realtimePipelines = [];
            state.capture = null;
        },
    },
});

export const {
    wsConnectionChanged,
    serverStateReceived,
    serverDisconnected,
    streamErrorReceived,
    streamErrorCleared,
    serverStartErrorReceived,
    serverStartErrorCleared,
} = connectionSlice.actions;
