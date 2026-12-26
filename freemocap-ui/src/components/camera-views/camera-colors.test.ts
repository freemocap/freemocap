import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {CalibratedCamera} from '@/services/server/transport/message-contract';
import {calibrationCameras} from '@/components/calibration-mode/calibration-cameras';
import {cameraColor, currentCameraIndices, matchesByIndex} from './camera-colors';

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

test('a calibrated camera that is gone keeps its index, unless another camera goes by that now', () => {
    const calibrated = [{id: 'left', index: 0}, {id: 'middle', index: 1}, {id: 'right', index: 2}];
    assert.deepEqual(currentCameraIndices(calibrated, [], [{id: 'middle', index: 1}, {id: 'right', index: 2}]), [0, 1, 2]);
    assert.deepEqual(currentCameraIndices(calibrated, [], [{id: 'middle', index: 0}, {id: 'right', index: 1}]), [null, 0, 1]);
    assert.deepEqual(currentCameraIndices(calibrated, [], [{id: 'new', index: 0}, {id: 'right', index: 2}, {id: 'far', index: 7}]), [null, 1, 2]);
    const live = (id: string, index: number, calibration_camera_id: string | null) => ({id, index, calibration_camera_id}) as CalibratedCamera;
    const before = [{id: 'left', index: 0}, {id: 'middle', index: 1}, {id: 'right', index: 2}];
    assert.deepEqual(currentCameraIndices(calibrated, [live('middle', 0, 'middle'), live('right', 1, 'right')], before), [null, 0, 1],
        'the list of cameras is from before it was unplugged');
    assert.deepEqual(currentCameraIndices(calibrated, [live('left', 0, null), live('new', 1, null)], before), [0, null, 2],
        'the server matched none of them');
    assert.deepEqual(currentCameraIndices(calibrated, [], [{id: 'left', index: 0}, {id: 'usb', index: 1}]), [0, 1, 2],
        'the server will take the new one for the one that had its index');
    assert.equal(cameraColor(null), 'var(--color-text-help)');
});

test('with an ID it does not know, the server goes by the index, for all cameras or for none', () => {
    const calibrated = [{id: 'left', index: 0}, {id: 'middle', index: 1}, {id: 'right', index: 2}];
    assert.equal(matchesByIndex(calibrated, [{id: 'usb1', index: 1}, {id: 'usb2', index: 2}]), true);
    assert.equal(matchesByIndex(calibrated, [{id: 'left', index: 0}, {id: 'usb', index: 2}]), true, 'one of them on another USB port');
    assert.equal(matchesByIndex(calibrated, [{id: 'usb1', index: 1}, {id: 'usb2', index: 7}]), false, 'no calibrated camera had that index');
    assert.equal(matchesByIndex(calibrated, [{id: 'left', index: 1}, {id: 'middle', index: 2}, {id: 'usb', index: 0}]), false,
        'the camera that had this index is at another one now');
    assert.equal(matchesByIndex(calibrated, [{id: 'left', index: 1}]), false, 'by their IDs, if it knows them all');
    assert.equal(matchesByIndex(calibrated, []), false);
});
