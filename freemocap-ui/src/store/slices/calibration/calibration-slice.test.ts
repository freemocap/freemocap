import test from 'node:test';
import assert from 'node:assert/strict';

import '@/store';
import { calibrationSlice } from './calibration-slice';
import {
    startCalibrationRecording,
    stopCalibrationRecording,
} from './calibration-thunks';
import { serverDisconnected } from '@/store/slices/connection/connection-slice';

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
