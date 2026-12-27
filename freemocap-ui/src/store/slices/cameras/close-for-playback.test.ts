import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {RootState} from '../../root-state-types';
import {selectPlaybackClosesCameras} from './close-for-playback';

function state({open = true, recording = false, saving = false} = {}): RootState {
    return {
        cameras: {cameras: [{connectionStatus: open ? 'connected' : 'available'}]},
        recording: {isRecording: recording, pendingOperation: saving ? {type: 'stop', timestamp: 0} : null},
        calibration: {isRecording: false},
        mocap: {isRecording: false},
    } as never;
}

test('playback closes open cameras, but never during a recording or while it starts or stops', () => {
    assert.equal(selectPlaybackClosesCameras(state()), true);
    assert.equal(selectPlaybackClosesCameras(state({open: false})), false);
    assert.equal(selectPlaybackClosesCameras(state({recording: true})), false);
    assert.equal(selectPlaybackClosesCameras(state({saving: true})), false);
});
