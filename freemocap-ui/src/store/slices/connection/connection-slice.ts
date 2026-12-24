import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import { AppStateMessage, ConnectionState } from './connection-types';

const initialState: ConnectionState = {
    streamError: null,
    serverStartError: null,
    isConnected: false,
    serverPid: null,
    mediapipeUnavailableReason: null,
    trackingPipelines: [],
    cameraGroups: [],
    realtimePipelines: [],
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
        serverStateReceived: (state, action: PayloadAction<AppStateMessage>) => {
            state.serverPid = action.payload.server_pid;
            state.mediapipeUnavailableReason = action.payload.mediapipe_unavailable_reason ?? null;
            state.trackingPipelines = action.payload.tracking_pipelines ?? [];
            state.cameraGroups = Object.values(action.payload.state.camera_groups);
            state.realtimePipelines = action.payload.state.realtime_pipelines ?? [];
        },
        // WebSocket dropped — clear server-derived state so nothing goes stale.
        serverDisconnected: (state) => {
            state.isConnected = false;
            state.serverPid = null;
            state.mediapipeUnavailableReason = null;
            state.cameraGroups = [];
            state.realtimePipelines = [];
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
