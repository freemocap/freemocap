import type {AppThunk} from '@/store/root-state-types';
import {PipelinePhase, pipelineDismissed, pipelineSnackbarHidden} from '@/store/slices/pipelines/pipelines-slice';
import {stopPipeline} from '@/store/slices/pipelines/pipelines-thunks';
import {applyRealtimePipeline, closePipeline} from '@/store/slices/realtime/realtime-thunks';
import {calibrationErrorCleared} from '@/store/slices/calibration/calibration-slice';
import {selectHasConnectedCameras} from '@/store/slices/cameras/cameras-selectors';
import {
    calibrationModeClosed, calibrationModeOpened, CalibrationPhase, calibrationRecordingLeft, selectCalibrationJob,
    selectCalibrationPhase,
} from './calibration-mode-slice';

/** While the view is open, `applyRealtimePipeline` tracks only the board and leaves the user's settings alone. Without
 *  cameras it would connect the chosen ones, so it waits until the user has connected them. */
export const openCalibrationMode = (): AppThunk => (dispatch, getState) => {
    const state = getState(), {isConnected, applyPending, pipelineConfig} = state.realtime;
    const realtimeWasOn = isConnected || applyPending;
    dispatch(calibrationErrorCleared());
    dispatch(calibrationModeOpened({realtimeWasOn, keepsRecording: selectCalibrationPhase(state) === CalibrationPhase.Calibrating}));
    if (realtimeWasOn || selectHasConnectedCameras(state)) void dispatch(applyRealtimePipeline(pipelineConfig));
};

/** For a job that was on show here. The progress panel has nothing to add about it. */
const jobDismissed = (basePipelineId: string): AppThunk => (dispatch, getState) => {
    dispatch(pipelineDismissed(basePipelineId));
    const {activePipelines, dismissedBasePipelineIds} = getState().pipelines;
    if (Object.values(activePipelines).every(pipeline => dismissedBasePipelineIds.includes(pipeline.basePipelineId))) {
        dispatch(pipelineSnackbarHidden());
    }
};

export const closeCalibrationMode = (): AppThunk => (dispatch, getState) => {
    const state = getState(), job = selectCalibrationJob(state);
    if (!state.calibrationMode.open) return;
    // Its videos are drawn after the calibration is done.
    const isDrawing = Object.values(state.pipelines.activePipelines).some(({basePipelineId, cameraId, phase}) =>
        basePipelineId === job?.basePipelineId && cameraId !== null && phase !== PipelinePhase.COMPLETE && phase !== PipelinePhase.FAILED);
    if (job?.completedAt !== undefined && !isDrawing) dispatch(jobDismissed(job.basePipelineId));
    dispatch(calibrationModeClosed({keepsRecording: selectCalibrationPhase(state) === CalibrationPhase.Calibrating}));
    if (state.calibrationMode.realtimeWasOn) void dispatch(applyRealtimePipeline(state.realtime.pipelineConfig));
    else void dispatch(closePipeline());
};

/** Give up on the calibration of the recording just made. Its videos stay. */
export const cancelCalibration = (): AppThunk => async (dispatch, getState) => {
    const job = selectCalibrationJob(getState());
    dispatch(calibrationRecordingLeft());
    if (!job || job.completedAt !== undefined) return;
    if (stopPipeline.fulfilled.match(await dispatch(stopPipeline(job.basePipelineId)))) dispatch(jobDismissed(job.basePipelineId));
};
