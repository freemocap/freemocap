import type {AppThunk} from '@/store/root-state-types';
import {pipelineDismissed, pipelineSnackbarHidden} from '@/store/slices/pipelines/pipelines-slice';
import {stopPipeline} from '@/store/slices/pipelines/pipelines-thunks';
import {applyRealtimePipeline, closePipeline} from '@/store/slices/realtime/realtime-thunks';
import {calibrationErrorCleared} from '@/store/slices/calibration/calibration-slice';
import {selectHasConnectedCameras} from '@/store/slices/cameras/cameras-selectors';
import {
    calibrationModeClosed, calibrationModeOpened, calibrationRecordingLeft, selectCalibrationJob,
} from './calibration-mode-slice';

/** While the view is open, `applyRealtimePipeline` tracks only the board and leaves the user's settings alone. Without
 *  cameras it would connect the chosen ones, so it waits until the user has connected them. */
export const openCalibrationMode = (): AppThunk => (dispatch, getState) => {
    const state = getState(), {isConnected, applyPending, pipelineConfig} = state.realtime;
    const realtimeWasOn = isConnected || applyPending;
    dispatch(calibrationErrorCleared());
    dispatch(calibrationModeOpened({realtimeWasOn}));
    if (realtimeWasOn || selectHasConnectedCameras(state)) void dispatch(applyRealtimePipeline(pipelineConfig));
};

export const closeCalibrationMode = (): AppThunk => (dispatch, getState) => {
    const state = getState(), job = selectCalibrationJob(state);
    if (!state.calibrationMode.open) return;
    if (job?.completedAt !== undefined) {
        // It was on show here. The progress window has nothing to add about it.
        dispatch(pipelineDismissed(job.basePipelineId));
        const {activePipelines, dismissedBasePipelineIds} = getState().pipelines;
        if (Object.values(activePipelines).every(({basePipelineId}) => dismissedBasePipelineIds.includes(basePipelineId))) {
            dispatch(pipelineSnackbarHidden());
        }
    }
    dispatch(calibrationModeClosed());
    if (state.calibrationMode.realtimeWasOn) void dispatch(applyRealtimePipeline(state.realtime.pipelineConfig));
    else void dispatch(closePipeline());
};

/** Give up on the calibration of the recording just made. Its videos stay. */
export const cancelCalibration = (): AppThunk => (dispatch, getState) => {
    const job = selectCalibrationJob(getState());
    if (job && job.completedAt === undefined) void dispatch(stopPipeline(job.basePipelineId));
    dispatch(calibrationRecordingLeft());
};
