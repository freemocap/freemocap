import {createSelector, createSlice, type PayloadAction} from '@reduxjs/toolkit';
import type {RootState} from '@/store/root-state-types';
import {serverDisconnected, serverStateReceived} from '@/store/slices/connection/connection-slice';
import {isCalibrationCapture} from '@/store/slices/connection/connection-types';
import {calibrateRecording, stopCalibrationRecording} from '@/store/slices/calibration/calibration-thunks';
import type {LoadedCalibration} from '@/store/slices/calibration/calibration-types';
import {selectActivePipelines, taskSnapshotReceived, type PipelineProgress} from '@/store/slices/pipelines/pipelines-slice';

/** The view that takes over the window while calibrating. What the server says decides what it shows; only whether it
 *  is open belongs to this window. */
export interface CalibrationModeState {
    open: boolean;
    /** Real-time processing was on before the view was opened, so it stays on after. */
    realtimeWasOn: boolean;
    /** The recording this view is about, from its first frame until the user moves on. */
    recordingPath: string | null;
    /** This connection has not yet said whether the server is calibrating, which reopens the view after a reload. */
    firstState: boolean;
    /** It is not known which recording the view is about, so a calibration that is running belongs to it. */
    rejoining: boolean;
}

const initialState: CalibrationModeState = {
    open: false, realtimeWasOn: false, recordingPath: null, firstState: true, rejoining: true,
};

export const calibrationModeSlice = createSlice({
    name: 'calibrationMode',
    initialState,
    reducers: {
        /** `keepsRecording`: the recording of before is still being calibrated, and the view goes on with it. */
        calibrationModeOpened: (state, action: PayloadAction<{realtimeWasOn: boolean; keepsRecording?: boolean}>) => {
            state.open = true;
            state.realtimeWasOn = action.payload.realtimeWasOn;
            if (!action.payload.keepsRecording) state.recordingPath = null;
            state.rejoining = false;
        },
        calibrationModeClosed: (state, action: PayloadAction<{keepsRecording: boolean} | undefined>) => {
            state.open = false;
            if (!action.payload?.keepsRecording) state.recordingPath = null;
            state.rejoining = false;
        },
        /** Done with this recording: the view is ready for the next one. */
        calibrationRecordingLeft: (state) => {
            state.recordingPath = null;
            state.rejoining = false;
        },
    },
    extraReducers: (builder) => {
        builder
            .addCase(serverStateReceived, (state, action) => {
                const {capture, realtime_pipelines} = action.payload.state;
                const calibrating = isCalibrationCapture(capture)
                    || (state.firstState && (realtime_pipelines ?? []).some(pipeline => pipeline.alive && pipeline.board_only));
                if (calibrating && !state.open) {
                    state.open = true;
                    state.realtimeWasOn = true;
                }
                if (isCalibrationCapture(capture)) state.recordingPath = capture.recording_path;
                state.firstState = false;
            })
            .addCase(serverDisconnected, (state) => {
                state.recordingPath = null;
                state.firstState = true;
                state.rejoining = true;
            })
            .addCase(stopCalibrationRecording.fulfilled, (state, action) => {
                state.recordingPath = action.payload.recording_path ?? state.recordingPath;
            })
            // Videos can be calibrated from this view too.
            .addCase(calibrateRecording.pending, (state, action) => {
                if (state.open) state.recordingPath = action.meta.arg.recordingPath;
            })
            .addCase(calibrateRecording.rejected, (state) => {
                if (state.open) state.recordingPath = null;
            })
            // What the server says from here on decides whether it still records, calibrates or neither.
            .addCase(stopCalibrationRecording.rejected, (state) => {
                state.recordingPath = null;
                state.rejoining = true;
            })
            .addCase(taskSnapshotReceived, (state, action) => {
                if (!state.rejoining || state.recordingPath !== null) return;
                const running = action.payload.tasks.findLast(
                    task => task.task_type === 'calibration' && ['queued', 'running'].includes(task.status));
                state.recordingPath = running?.recording?.full_path ?? null;
            });
    },
});

export const {calibrationModeOpened, calibrationModeClosed, calibrationRecordingLeft} = calibrationModeSlice.actions;

export const CalibrationPhase = {
    Ready: 'ready',
    Recording: 'recording',
    Calibrating: 'calibrating',
    Calibrated: 'calibrated',
} as const;
export type CalibrationPhase = (typeof CalibrationPhase)[keyof typeof CalibrationPhase];

export const selectCalibrationModeOpen = (state: RootState): boolean => state.calibrationMode.open;
export const selectCalibrationModeRecordingPath = (state: RootState): string | null => state.calibrationMode.recordingPath;

/** Through a link or a mapped drive one folder has several paths, but always the same name. */
const nameOf = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? '';

/** The newest job that calibrates this view's recording. */
export const selectCalibrationJob = createSelector(
    [selectActivePipelines, selectCalibrationModeRecordingPath],
    (pipelines, path): PipelineProgress | null => path === null ? null : Object.values(pipelines).findLast(pipeline =>
        pipeline.pipelineType === 'calibration' && pipeline.cameraId === null && nameOf(pipeline.recordingPath) === nameOf(path)) ?? null,
);

/** The calibration that was made from this view's recording, as soon as it is loaded. */
export const selectFinishedCalibration = (state: RootState): LoadedCalibration | null => {
    const {recordingPath} = state.calibrationMode, {loadedCalibration} = state.calibration;
    if (recordingPath === null || loadedCalibration === null) return null;
    return nameOf(loadedCalibration.path.replace(/[\\/][^\\/]*$/, '')) === nameOf(recordingPath) ? loadedCalibration : null;
};

export const selectCalibrationPhase = (state: RootState): CalibrationPhase => {
    if (state.calibration.isRecording) return CalibrationPhase.Recording;
    if (state.calibrationMode.recordingPath === null) return CalibrationPhase.Ready;
    switch (selectCalibrationJob(state)?.taskStatus) {
        case 'complete': return CalibrationPhase.Calibrated;
        case 'failed': case 'cancelled': return CalibrationPhase.Ready;
        // Without a job yet: the recording has just ended, and the server is about to start one.
        default: return CalibrationPhase.Calibrating;
    }
};
