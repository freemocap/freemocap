import {createListenerMiddleware} from '@reduxjs/toolkit';
import {snapshotEqual} from '@/services/server/transport/snapshot-equality';
import type {RootState} from './root-state-types';
import {applyRealtimePipeline} from './slices/realtime/realtime-thunks';
import {restoreCalibrationSelection, loadRealtimeCalibrationDefault, setGroundPlane} from './slices/calibration/calibration-thunks';
import {saveCalibrationTransform} from './slices/calibration/calibration-save';
import {selectActiveRecordingFullPath} from './slices/active-recording/active-recording-slice';
import {calibrationConfigUpdated, recordingCalibrationDefaultReset} from './slices/calibration/calibration-slice';
import {selectHasConnectedCameras} from './slices/cameras/cameras-selectors';

export const calibrationSelectionListenerMiddleware = createListenerMiddleware();

const startListening = calibrationSelectionListenerMiddleware.startListening.withTypes<RootState>();
startListening({
    predicate: (_, current, previous) => selectActiveRecordingFullPath(current) !== selectActiveRecordingFullPath(previous),
    effect: (_, api) => { api.dispatch(recordingCalibrationDefaultReset()); },
});
// The board entered for the next calibration is the one to look for while the calibration view is open.
startListening({
    predicate: (action, current, previous) => calibrationConfigUpdated.match(action) && current.calibrationMode.open && selectHasConnectedCameras(current)
        && (current.calibration.config.boardMode !== previous.calibration.config.boardMode
            || !snapshotEqual(current.calibration.config.charucoBoard, previous.calibration.config.charucoBoard)),
    effect: (_, api) => { void api.dispatch(applyRealtimePipeline(api.getState().realtime.pipelineConfig)); },
});
// The view may be open before its cameras are connected, or again after the server was restarted.
startListening({
    predicate: (_, current, previous) => current.calibrationMode.open && !current.calibration.isRecording
        && selectHasConnectedCameras(current) && !selectHasConnectedCameras(previous)
        && !current.realtime.isConnected && !current.realtime.applyPending,
    effect: (_, api) => { void api.dispatch(applyRealtimePipeline(api.getState().realtime.pipelineConfig)); },
});
startListening({
    predicate: (action, current, previous) => !restoreCalibrationSelection.fulfilled.match(action)
        && !loadRealtimeCalibrationDefault.fulfilled.match(action)
        && !loadRealtimeCalibrationDefault.rejected.match(action)
        && !restoreCalibrationSelection.rejected.match(action)
        && !saveCalibrationTransform.fulfilled.match(action)
        && !setGroundPlane.fulfilled.match(action)
        && current.calibration.loadedCalibration !== previous.calibration.loadedCalibration,
    effect: (_, api) => {
        const state = api.getState();
        if (!state.realtime.isConnected || state.calibration.loadRequestId || state.calibration.error) return;
        void api.dispatch(applyRealtimePipeline({
            ...state.realtime.pipelineConfig,
            aggregator_config: {
                ...state.realtime.pipelineConfig.aggregator_config,
                calibration_toml_path: state.calibration.loadedCalibration?.path ?? null,
            },
        }));
    },
});
