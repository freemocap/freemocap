import test from 'node:test';
import assert from 'node:assert/strict';

import '@/store';
import { calibrationSlice } from './calibration-slice';
import {
    restoreCalibrationSelection,
    startCalibrationRecording,
    stopCalibrationRecording,
} from './calibration-thunks';
import type { LoadedCalibration } from './calibration-types';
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

test('a calibration that could not be asked for is asked for again when the server is back', () => {
    const asked = calibrationReducer(undefined, restoreCalibrationSelection.pending('first', undefined));
    assert.equal(asked.mostRecentLoadAttempted, true);
    const cutOff = calibrationReducer(asked, serverDisconnected());
    assert.deepEqual([cutOff.mostRecentLoadAttempted, cutOff.loadRequestId], [false, null]);
    const refused = calibrationReducer(asked, restoreCalibrationSelection.rejected(new Error('starting'), 'first', undefined));
    assert.equal(refused.mostRecentLoadAttempted, true, 'not over and over while the server stays the same');
    assert.equal(calibrationReducer(refused, serverDisconnected()).mostRecentLoadAttempted, false);
});

test('a calibration that is loaded stays when the server goes away', () => {
    const calibration = { path: 'calibration.toml' } as LoadedCalibration;
    const asked = calibrationReducer(undefined, restoreCalibrationSelection.pending('first', undefined));
    const loaded = calibrationReducer(asked, restoreCalibrationSelection.fulfilled(calibration, 'first', undefined));
    const after = calibrationReducer(loaded, serverDisconnected());
    assert.deepEqual([after.loadedCalibration, after.mostRecentLoadAttempted], [calibration, true]);
});
