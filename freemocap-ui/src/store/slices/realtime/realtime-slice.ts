import {createSlice, PayloadAction} from "@reduxjs/toolkit";
import {defaultRealtimePipelineConfig, PipelineState, RealtimePipelineConfig} from "@/store/slices/realtime/realtime-types";
import {applyRealtimePipeline, closePipeline, fetchTemporalConfig, applyTemporalConfig} from "@/store/slices/realtime/realtime-thunks";
import {serverStateReceived, serverDisconnected} from "@/store/slices/connection/connection-slice";
import {matchesSavedManualOffset, saveCalibrationTransform} from '@/store/slices/calibration/calibration-save';
import {loadCalibrationForRecording, setGroundPlane} from '@/store/slices/calibration/calibration-thunks';
import {realtimePipelineSettings, acceptedRealtimeSettings} from './realtime-settings';
import {isStartupStopped} from '@/services/server/startup-stopped';

const initialState: PipelineState = {
    applyPending: false,
    applyRequestId: null,
    closeRequestId: null,
    temporalStatus: null,
    temporalLoading: false,
    temporalError: null,
    pipelineConfig: defaultRealtimePipelineConfig,
    cameraGroupId: null,
    pipelineId: null,
    isConnected: false,
    isLoading: false,
    error: null,
    startsWithCameras: true,
};

export const realtimeSlice = createSlice({
    name: 'realtime',
    initialState,
    reducers: {
        pipelineStateReset: () => initialState,

        pipelineConfigUpdated: (state, action: PayloadAction<RealtimePipelineConfig>) => {
            state.pipelineConfig = realtimePipelineSettings(action.payload);
        },

        realtimeStartsWithCamerasSet: (state, action: PayloadAction<boolean>) => {
            state.startsWithCameras = action.payload;
        },

        pipelineErrorCleared: (state) => {
            state.error = null;
        },
        pipelineErrorReceived: (state, action: PayloadAction<string>) => {
            state.error = action.payload;
        },
    },
    extraReducers: (builder) => {
        builder
            .addCase(fetchTemporalConfig.fulfilled, (state, action) => {
                state.temporalStatus = action.payload;
                state.temporalError = null;
                const current = state.pipelineConfig.aggregator_config;
                current.realtime_filter_config = action.payload.requested ?? current.realtime_filter_config ?? action.payload.defaults;
            })
            .addCase(fetchTemporalConfig.rejected, (state, action) => {
                state.temporalError = action.error.message ?? 'Could not read filter settings';
            })
            .addCase(applyTemporalConfig.pending, (state) => {
                state.temporalLoading = true;
                state.temporalError = null;
            })
            .addCase(applyTemporalConfig.fulfilled, (state, action) => {
                state.temporalLoading = false;
                state.temporalStatus = action.payload;
                if (action.payload.requested) state.pipelineConfig.aggregator_config.realtime_filter_config = action.payload.requested;
            })
            .addCase(applyTemporalConfig.rejected, (state, action) => {
                state.temporalLoading = false;
                state.temporalError = action.error.message ?? 'Could not apply filter settings';
            });
        builder
            .addCase(saveCalibrationTransform.pending, (state) => {
                state.isLoading = true;
            })
            .addCase(saveCalibrationTransform.fulfilled, (state, action) => {
                state.isLoading = false;
                const config = state.pipelineConfig.aggregator_config;
                if (config.calibration_toml_path === action.payload.path
                    && (!action.meta.arg || matchesSavedManualOffset(
                        action.meta.arg, config.reference_transform?.matrix ?? null,
                    ))) {
                    config.reference_transform = null;
                }
            })
            .addCase(saveCalibrationTransform.rejected, (state) => {
                state.isLoading = false;
            })
            // The calibration stands on another ground plane now than the offset was made for.
            .addCase(setGroundPlane.fulfilled, (state, action) => {
                if (action.payload.calibration) state.pipelineConfig.aggregator_config.reference_transform = null;
            })
            // The manual offset moves the calibration it was made for, and this is a new one.
            .addCase(loadCalibrationForRecording.fulfilled, (state) => {
                state.pipelineConfig.aggregator_config.reference_transform = null;
            });
        builder
            // ========== Apply Pipeline (POST /realtime/apply) ==========
            .addCase(applyRealtimePipeline.pending, (state, action) => {
                state.applyPending = true;
                state.applyRequestId = action.meta.requestId;
                state.closeRequestId = null;
                state.isLoading = true;
                state.error = null;
            })
            .addCase(applyRealtimePipeline.fulfilled, (state, action) => {
                if (state.applyRequestId !== action.meta.requestId) return;
                state.applyRequestId = null;
                state.applyPending = false;
                state.cameraGroupId = action.payload.camera_group_id;
                state.pipelineId = action.payload.pipeline_id;
                state.pipelineConfig = acceptedRealtimeSettings(action.payload.resolved_config, action.meta.arg);
                state.isConnected = true;
                state.isLoading = false;
                state.error = null;
            })
            .addCase(applyRealtimePipeline.rejected, (state, action) => {
                if (state.applyRequestId !== action.meta.requestId) return;
                state.applyRequestId = null;
                state.applyPending = false;
                state.isLoading = false;
                state.error = isStartupStopped(action.error) || action.meta.aborted ? null : action.error.message || 'Failed to apply pipeline';
            })

            // ========== Close Pipeline (DELETE /realtime/all/close) ==========
            .addCase(closePipeline.pending, (state, action) => {
                state.closeRequestId = action.meta.requestId;
                state.applyRequestId = null;
                state.applyPending = false;
                state.isLoading = true;
                state.error = null;
            })
            .addCase(closePipeline.fulfilled, (state, action) => {
                if (state.closeRequestId !== action.meta.requestId) return;
                state.closeRequestId = null;
                state.cameraGroupId = null;
                state.pipelineId = null;
                state.isConnected = false;
                state.isLoading = false;
            })
            .addCase(closePipeline.rejected, (state, action) => {
                if (state.closeRequestId !== action.meta.requestId) return;
                state.closeRequestId = null;
                state.isLoading = false;
                state.error = action.error.message || 'Failed to close pipeline';
            })

            // ========== Server state snapshot (authoritative) ==========
            // Current server observations supersede the client's previous picture,
            // including while an HTTP command is outstanding.
            .addCase(serverStateReceived, (state, action) => {
                const pipelines = action.payload.state.realtime_pipelines ?? [];
                const alive = pipelines.find(p => p.alive);
                if (alive) {
                    state.isConnected = true;
                    state.pipelineId = alive.id;
                    state.cameraGroupId = alive.camera_group_id;
                    state.error = null;
                } else {
                    state.isConnected = false;
                    state.pipelineId = null;
                    state.cameraGroupId = null;
                }
            })

            // On websocket disconnect, reset so nothing goes stale.
            .addCase(serverDisconnected, (state) => {
                state.applyRequestId = null;
                state.closeRequestId = null;
                state.applyPending = false;
                state.isLoading = false;
                state.temporalLoading = false;
                state.error = null;
                state.temporalError = null;
                state.temporalStatus = null;
                state.isConnected = false;
                state.pipelineId = null;
                state.cameraGroupId = null;
            });
    },
});

export const {pipelineStateReset, pipelineConfigUpdated, pipelineErrorCleared, pipelineErrorReceived, realtimeStartsWithCamerasSet} = realtimeSlice.actions;
