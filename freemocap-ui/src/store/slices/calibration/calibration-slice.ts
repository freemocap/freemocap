import {CalibrationAlignmentMethodSchema, CalibrationCreationAlignmentMethodSchema, CalibrationBoardMode, CalibrationSolverMethodSchema} from "./calibration-types";
import {createSelector, createSlice, isAnyOf, PayloadAction} from '@reduxjs/toolkit';
import {RootState} from '../../root-state-types';
import {loadFromStorage} from '@/store/persistence';
import {saveCalibrationTransform} from './calibration-save';
import {serverDisconnected, serverStateReceived} from '@/store/slices/connection/connection-slice';
import {isCalibrationCapture} from '@/store/slices/connection/connection-types';
import {
    calibrateRecording,
    loadCalibrationForRecording,
    loadRecordingCalibrationDefault,
    loadCalibrationToml,
    loadMostRecentCalibration, loadRealtimeCalibrationDefault, restoreCalibrationSelection,
    setGroundPlane,
    startCalibrationRecording,
    stopCalibrationRecording,
} from '@/store/slices/calibration/calibration-thunks';
import {
    selectActiveRecordingFullPath,
    selectActiveRecordingOrigin,
} from '@/store/slices/active-recording/active-recording-slice';

export type {
    CalibrationSolverMethod,
    CharucoBoardConfig,
    CalibrationConfig,
    CalibrationCameraData,
    LoadedCalibration,
} from './calibration-types';
import type { CalibrationConfig, LoadedCalibration } from './calibration-types';

export interface CalibrationDirectoryInfo {
    exists: boolean;
    canRecord: boolean;
    canCalibrate: boolean;
    cameraCalibrationTomlPath: string | null;
    hasSynchronizedVideos: boolean;
    hasVideos: boolean;
    errorMessage: string | null;
}

export interface CalibrationState {
    config: CalibrationConfig;
    isRecording: boolean;
    recordingProgress: number;
    isLoading: boolean;
    isSaving: boolean;
    isSettingGroundPlane: boolean;
    /** Why the last click did not set the ground plane. It is said beside the button and not with the other errors. */
    groundPlaneError: string | null;
    /** The server keeps a ground plane for the next calibration. */
    isGroundPlaneSet: boolean;
    /** Why the calibration in use was left as it is when the ground plane was set. */
    keptCalibration: string | null;
    error: string | null;
    directoryInfo: CalibrationDirectoryInfo | null;
    loadedCalibration: LoadedCalibration | null;
    loadRequestId: string | null;
    defaultRecordingPath: string | null;
    mostRecentLoadAttempted: boolean;
    dismissedCalibrationPath: string | null;
}

const DEFAULT_CALIBRATION_CONFIG: CalibrationConfig = {
    boardMode: CalibrationBoardMode.AUTO,
    charucoBoard: { squares_x: 5, squares_y: 3, square_length_mm: 54 },
    minSharedViewsPerCamera: 200,
    autoStopOnMinViewCount: true,
    solverMethod: CalibrationSolverMethodSchema.enum.anipose,
    alignmentMethod: CalibrationAlignmentMethodSchema.enum.charuco,
};

const _persistedCalibrationConfig = loadFromStorage<
    (Omit<Partial<CalibrationConfig>, 'alignmentMethod'> & {alignmentMethod?: unknown}) | null
>('calibration.config', null);

const initialState: CalibrationState = {
    config: {
        ...DEFAULT_CALIBRATION_CONFIG,
        ..._persistedCalibrationConfig,
        alignmentMethod: CalibrationCreationAlignmentMethodSchema.nullable()
            .catch(DEFAULT_CALIBRATION_CONFIG.alignmentMethod)
            .parse(_persistedCalibrationConfig?.alignmentMethod === CalibrationAlignmentMethodSchema.enum.person
                ? null : _persistedCalibrationConfig?.alignmentMethod),
        solverMethod: CalibrationSolverMethodSchema
            .catch(DEFAULT_CALIBRATION_CONFIG.solverMethod)
            .parse(_persistedCalibrationConfig?.solverMethod),
    },
    isRecording: false,
    recordingProgress: 0,
    isLoading: false,
    isSaving: false,
    isSettingGroundPlane: false,
    groundPlaneError: null,
    isGroundPlaneSet: false,
    keptCalibration: null,
    error: null,
    directoryInfo: null,
    loadedCalibration: null,
    loadRequestId: null,
    defaultRecordingPath: null,
    mostRecentLoadAttempted: false,
    dismissedCalibrationPath: null,
};

export const calibrationSlice = createSlice({
    name: 'calibration',
    initialState,
    reducers: {
        recordingCalibrationDefaultReset: (state) => {
            state.defaultRecordingPath = null;
        },
        calibrationConfigUpdated: (state, action: PayloadAction<Partial<CalibrationConfig>>) => {
            const config = { ...state.config, ...action.payload };
            config.alignmentMethod = CalibrationCreationAlignmentMethodSchema.nullable().parse(config.alignmentMethod);
            state.config = config;
        },
        calibrationProgressUpdated: (state, action: PayloadAction<number>) => {
            state.recordingProgress = action.payload;
        },
        calibrationErrorReceived: (state, action: PayloadAction<string>) => {
            state.error = action.payload;
        },
        calibrationErrorCleared: (state) => {
            state.error = null;
            state.groundPlaneError = null;
        },
        calibrationDirectoryInfoUpdated: (state, action: PayloadAction<CalibrationDirectoryInfo>) => {
            state.directoryInfo = action.payload;
        },
        calibrationPipelineProgressReceived: (state, action: PayloadAction<{phase: string; detail: string}>) => {
            if (action.payload.phase === 'failed') state.error = action.payload.detail;
            if (action.payload.phase === 'complete' || action.payload.phase === 'failed') {
                state.isLoading = false;
            }
        },
        calibrationLoadedFromBundle: (state, action: PayloadAction<LoadedCalibration | null>) => {
            state.loadRequestId = null;
            state.loadedCalibration = action.payload;
            state.error = null;
        },
        calibrationAutoLoadDismissed: (state, action: PayloadAction<string | null>) => {
            state.dismissedCalibrationPath = action.payload;
        },
        resetCalibrationState: () => initialState,
    },
    extraReducers: (builder) => {
        builder.addCase(serverDisconnected, (state) => {
            state.loadRequestId = null;
            // Without an answer nothing is known about the calibration the server uses, so ask the next one.
            state.mostRecentLoadAttempted = state.loadedCalibration !== null;
            state.isSaving = false;
            state.isSettingGroundPlane = false;
            state.groundPlaneError = null;
            state.isGroundPlaneSet = false;
            state.keptCalibration = null;
            state.isLoading = false;
            state.isRecording = false;
            state.recordingProgress = 0;
            state.error = null;
        });
        // The server says what is being recorded, also when another window started or stopped it.
        builder.addCase(serverStateReceived, (state, action) => {
            state.isRecording = isCalibrationCapture(action.payload.state.capture);
            state.isGroundPlaneSet = (action.payload.state.realtime_pipelines ?? []).some(pipeline => pipeline.alive && pipeline.ground_plane_set);
            if (!state.isGroundPlaneSet) state.keptCalibration = null;
        });
        builder
            .addCase(saveCalibrationTransform.pending, (state) => {
                state.isSaving = true;
                state.error = null;
            })
            .addCase(saveCalibrationTransform.fulfilled, (state, action) => {
                state.isSaving = false;
                if (state.loadedCalibration?.path === action.payload.path) {
                    state.loadedCalibration = action.payload;
                }
            })
            .addCase(saveCalibrationTransform.rejected, (state, action) => {
                state.isSaving = false;
                state.error = action.payload ?? action.error.message ?? 'Could not save calibration.';
            });
        builder
            .addCase(setGroundPlane.pending, (state) => {
                state.isSettingGroundPlane = true;
                state.groundPlaneError = null;
                state.keptCalibration = null;
            })
            .addCase(setGroundPlane.fulfilled, (state, action) => {
                state.isSettingGroundPlane = false;
                state.isGroundPlaneSet = true;
                state.keptCalibration = action.payload.kept_calibration;
                if (action.payload.calibration) state.loadedCalibration = action.payload.calibration;
            })
            .addCase(setGroundPlane.rejected, (state, action) => {
                state.isSettingGroundPlane = false;
                state.groundPlaneError = action.payload ?? action.error.message ?? 'Could not set the ground plane.';
            });
        builder
            .addCase(startCalibrationRecording.pending, (state) => {
                state.isLoading = true;
                state.error = null;
            })
            .addCase(startCalibrationRecording.fulfilled, (state) => {
                state.isLoading = false;
                state.isRecording = true;
                state.recordingProgress = 0;
            })
            .addCase(startCalibrationRecording.rejected, (state, action) => {
                state.isLoading = false;
                state.error = action.payload || 'Failed to start recording';
            });

        builder
            .addCase(stopCalibrationRecording.pending, (state) => {
                state.isLoading = true;
                state.error = null;
            })
            .addCase(stopCalibrationRecording.fulfilled, (state) => {
                state.isLoading = false;
                state.isRecording = false;
                state.recordingProgress = 0;
            })
            .addCase(stopCalibrationRecording.rejected, (state, action) => {
                state.isLoading = false;
                state.error = action.payload || 'Failed to stop recording';
            });

        builder
            .addCase(calibrateRecording.pending, (state) => {
                state.isLoading = true;
                state.error = null;
            })
            .addCase(calibrateRecording.fulfilled, (state) => {
                state.isLoading = false;
            })
            .addCase(calibrateRecording.rejected, (state, action) => {
                state.isLoading = false;
                state.error = action.payload || 'Failed to calibrate recording';
            });

        builder
            .addMatcher(isAnyOf(loadRecordingCalibrationDefault.pending, loadCalibrationToml.pending, loadCalibrationForRecording.pending, loadMostRecentCalibration.pending, loadRealtimeCalibrationDefault.pending, restoreCalibrationSelection.pending), (state, action) => {
                if (loadRecordingCalibrationDefault.pending.match(action)) state.defaultRecordingPath = action.meta.arg;
                state.loadRequestId = action.meta.requestId;
                state.error = null;
                if (isAnyOf(loadMostRecentCalibration.pending, loadRealtimeCalibrationDefault.pending, restoreCalibrationSelection.pending)(action)) state.mostRecentLoadAttempted = true;
            })
            .addMatcher(isAnyOf(loadRecordingCalibrationDefault.fulfilled, loadCalibrationToml.fulfilled, loadCalibrationForRecording.fulfilled, loadMostRecentCalibration.fulfilled, loadRealtimeCalibrationDefault.fulfilled, restoreCalibrationSelection.fulfilled), (state, action) => {
                if (state.loadRequestId !== action.meta.requestId) return;
                state.loadRequestId = null;
                state.loadedCalibration = action.payload;
                state.dismissedCalibrationPath = null;
            })
            .addMatcher(isAnyOf(loadRecordingCalibrationDefault.rejected, loadCalibrationToml.rejected, loadCalibrationForRecording.rejected, loadMostRecentCalibration.rejected, loadRealtimeCalibrationDefault.rejected, restoreCalibrationSelection.rejected), (state, action) => {
                if (state.loadRequestId !== action.meta.requestId) return;
                state.loadRequestId = null;
                if (action.meta.aborted) return;
                state.loadedCalibration = null;
                state.error = action.payload || action.error.message || 'Failed to load calibration';
            });
    },
});

export const selectCalibration = (state: RootState) => state.calibration;
export const selectCalibrationConfig = (state: RootState) => state.calibration.config;
export const selectCalibrationIsLoading = (state: RootState) => state.calibration.isLoading;
export const selectCalibrationIsRecording = (state: RootState) => state.calibration.isRecording;
export const selectCalibrationProgress = (state: RootState) => state.calibration.recordingProgress;
export const selectCalibrationError = (state: RootState) => state.calibration.error;
export const selectCalibrationDirectoryInfo = (state: RootState) => state.calibration.directoryInfo;
export const selectLoadedCalibration = (state: RootState) => state.calibration.loadedCalibration;
export const selectDismissedCalibrationPath = (state: RootState) => state.calibration.dismissedCalibrationPath;

export const selectCalibrationRecordingPath = selectActiveRecordingFullPath;

export const selectIsUsingManualCalibrationPath = createSelector(
    [selectActiveRecordingOrigin],
    (origin) => origin === 'browsed',
);

export const {
    recordingCalibrationDefaultReset,
    calibrationConfigUpdated,
    calibrationProgressUpdated,
    calibrationErrorReceived,
    calibrationErrorCleared,
    calibrationDirectoryInfoUpdated,
    calibrationPipelineProgressReceived,
    calibrationLoadedFromBundle,
    calibrationAutoLoadDismissed,
    resetCalibrationState,
} = calibrationSlice.actions;
