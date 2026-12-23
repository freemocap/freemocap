import assert from 'node:assert/strict';
import {test} from 'node:test';
import {describeCameraLoss} from './camera-loss-message';

const loss = {
    id: 'loss', lost_cameras: {a: 'WebCamera'}, remaining_camera_ids: ['b', 'c'], recording_continues: false,
    saved_recording_path: null, recording_error: null, restart_error: null,
};

test('says which camera left and what carries on', () => {
    assert.equal(describeCameraLoss(loss), 'Camera disconnected: WebCamera. Still streaming with 2 cameras.');
    assert.match(describeCameraLoss({...loss, recording_continues: true}), /Still recording with 2 cameras/);
});

test('reports how an ended recording was left', () => {
    const ended = {...loss, remaining_camera_ids: []};
    assert.match(describeCameraLoss({...ended, saved_recording_path: '/data/session'}), /saved to \/data\/session/);
    assert.match(describeCameraLoss({...ended, recording_error: 'disk full'}), /could not be saved: disk full/);
});
