import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {CalibratedCamera} from '@/services/server/transport/message-contract';
import {calibrationCameras} from '@/components/calibration-mode/calibration-cameras';
import {cameraColor, currentCameraIndices} from './camera-colors';

test('a camera keeps its color when others are connected or left out', () => {
    const color = (cameras: Array<{id: string; index: number}>) => calibrationCameras(cameras).find(({id}) => id === 'three')?.color;
    const three = {id: 'three', index: 3};
    assert.equal(color([three]), 'var(--camera-4)');
    assert.equal(color([{id: 'zero', index: 0}, {id: 'one', index: 1}, three]), 'var(--camera-4)');
    assert.deepEqual([0, 6, 7, 8].map(cameraColor), ['var(--camera-1)', 'var(--camera-7)', 'var(--camera-1)', 'var(--camera-2)']);
});

test('a calibrated camera goes by the index, and so the color, of the live camera it stands for', () => {
    const calibrated = [{id: 'left', index: 0}, {id: 'right', index: 1}];
    const live = (id: string, index: number, calibration_camera_id: string | null) => ({id, index, calibration_camera_id}) as CalibratedCamera;
    assert.deepEqual(currentCameraIndices(calibrated, [], []), [0, 1], 'nothing connected');
    assert.deepEqual(currentCameraIndices(calibrated, [], [{id: 'right', index: 4}]), [0, 4], 'one is at another index today');
    assert.deepEqual(currentCameraIndices(calibrated, [live('usb-2', 2, 'left'), live('usb-5', 5, 'right')], [{id: 'left', index: 6}]),
        [2, 5], 'the server matched them by geometry');
});
