import test from 'node:test';
import assert from 'node:assert/strict';

import '@/store';
import { calibrationSlice } from './calibration-slice';
import { selectOtherRecordingRuns } from '@/store/slices/recording/recording-slice';
import {
    startCalibrationRecording,
    stopCalibrationRecording,
} from './calibration-thunks';
import { serverDisconnected, serverStateReceived } from '@/store/slices/connection/connection-slice';

const calibrationReducer = calibrationSlice.reducer;

test('serverDisconnected clears active calibration recording and loading flags', () => {
    let state = calibrationReducer(undefined, { type: 'init' });
    state = calibrationReducer(state, startCalibrationRecording.fulfilled(undefined as never, 'req-1', undefined));
    state = calibrationReducer(state, stopCalibrationRecording.pending('req-2', undefined));
    assert.equal(state.isRecording, true);
    assert.equal(state.isLoading, true);

    state = calibrationReducer(state, serverDisconnected());
    assert.equal(state.isRecording, false);
    assert.equal(state.isLoading, false);
    assert.equal(state.recordingProgress, 0);
});

test('a calibration recording ends when the server stops recording, but not from a state sent before the start', () => {
    const server = (recording_in_progress: boolean) =>
        serverStateReceived({ state: { camera_groups: { group: { recording_in_progress } } } } as never);
    let state = calibrationReducer(undefined, { type: 'init' });
    state = calibrationReducer(state, startCalibrationRecording.fulfilled(undefined as never, 'req-1', undefined));
    state = calibrationReducer(state, server(false));
    assert.equal(state.isRecording, true);
    state = calibrationReducer(state, server(true));
    assert.equal(state.isRecording, true);
    state = calibrationReducer(state, server(false));
    assert.equal(state.isRecording, false);
});

test('only a calibration or mocap recording takes over the session recording button', () => {
    const runs = (own: string | null, calibration: object) => selectOtherRecordingRuns({
        recording: { isRecording: true, recordingName: own }, calibration, mocap: { isRecording: false } } as never);
    assert.equal(runs(null, { isRecording: true, isLoading: false }), true);
    assert.equal(runs(null, { isRecording: false, isLoading: true }), true);
    assert.equal(runs('session', { isRecording: false, isLoading: true }), false);
    assert.equal(runs(null, { isRecording: false, isLoading: false }), false);
});

test('stopCalibrationRecording.rejected clears isLoading so stop button can be retried', () => {
    let state = calibrationReducer(undefined, { type: 'init' });
    state = calibrationReducer(state, startCalibrationRecording.fulfilled(undefined as never, 'req-1', undefined));
    state = calibrationReducer(state, stopCalibrationRecording.pending('req-2', undefined));
    assert.equal(state.isRecording, true);
    assert.equal(state.isLoading, true);

    state = calibrationReducer(
        state,
        stopCalibrationRecording.rejected(new Error('network error'), 'req-2', undefined, 'Failed to stop'),
    );
    assert.equal(state.isRecording, true);
    assert.equal(state.isLoading, false);
    assert.equal(state.error, 'Failed to stop');
});
