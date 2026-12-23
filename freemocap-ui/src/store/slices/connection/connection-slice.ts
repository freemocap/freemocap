import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import { AppStateMessage, ConnectionState } from './connection-types';

const initialState: ConnectionState = {
    streamError: null,
    serverStartError: null,
    isConnected: false,
    serverPid: null,
    mediapipeUnavailableReason: null,
    cameraGroups: [],
    realtimePipelines: [],
    cameraLoss: null,
    dismissedCameraLossId: null,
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
            state.cameraGroups = Object.values(action.payload.state.camera_groups);
            state.realtimePipelines = action.payload.state.realtime_pipelines ?? [];
            state.cameraLoss = action.payload.state.camera_loss ?? null;
        },
        // WebSocket dropped — clear server-derived state so nothing goes stale.
        serverDisconnected: (state) => {
            state.isConnected = false;
            state.serverPid = null;
            state.mediapipeUnavailableReason = null;
            state.cameraGroups = [];
            state.realtimePipelines = [];
            state.cameraLoss = null;
        },
        cameraLossDismissed: (state) => {
            state.dismissedCameraLossId = state.cameraLoss?.id ?? null;
        },
    },
});

export const {
    wsConnectionChanged,
    serverStateReceived,
    serverDisconnected,
    cameraLossDismissed,
    streamErrorReceived,
    streamErrorCleared,
    serverStartErrorReceived,
    serverStartErrorCleared,
} = connectionSlice.actions;
