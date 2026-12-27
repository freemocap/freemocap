import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';
import {store} from '@/store';
import {serverDisconnected} from '@/store/slices/connection/connection-slice';
import {commonValue, editCameras, isAutoExposed, rotateCameras, stepExposure, toggleRealtime} from './camera-edits';
import {cameraRealtimeToggled} from './cameras-slice';
import {detectCameras} from './cameras-thunks';
import {type Camera, type CameraConfig, createDefaultCameraConfig, EXPOSURE_MAX, EXPOSURE_MIN} from './cameras-types';

Object.assign(globalThis, {localStorage: {getItem: () => null, setItem: () => undefined, removeItem: () => undefined}});

const camera = (index: number, changes: Partial<CameraConfig>): Camera => {
    const config = {...createDefaultCameraConfig(`usb${index}`, index, 'USB Camera'), ...changes};
    return {id: `usb${index}`, index, name: 'USB Camera', actualConfig: config, desiredConfig: config, hasConfigMismatch: false,
        connectionStatus: 'available', selected: true, realtimeEnabled: true, deviceInfo: {}};
};
const have = (...changes: Partial<CameraConfig>[]) => {
    store.dispatch(detectCameras.fulfilled([], 'none', undefined));
    store.dispatch(detectCameras.fulfilled(changes.map((change, index) => camera(index, change)), 'found', undefined));
};
const cameras = () => store.getState().cameras.cameras;
const each = (setting: keyof CameraConfig) => cameras().map(({desiredConfig}) => desiredConfig[setting]);

beforeEach(() => { store.dispatch(serverDisconnected()); });

test('a step for all keeps the differences between the cameras', () => {
    have({exposure: -6}, {exposure: -8});
    store.dispatch(stepExposure(cameras(), 1));
    assert.deepEqual(each('exposure'), [-5, -7]);
    store.dispatch(stepExposure(cameras(), -1));
    assert.deepEqual(each('exposure'), [-6, -8]);
});

test('a camera stops at its limit while the others go on', () => {
    have({exposure: EXPOSURE_MAX}, {exposure: EXPOSURE_MIN});
    store.dispatch(stepExposure(cameras(), 1));
    assert.deepEqual(each('exposure'), [EXPOSURE_MAX, EXPOSURE_MIN + 1]);
    store.dispatch(stepExposure(cameras(), -1));
    store.dispatch(stepExposure(cameras(), -1));
    assert.deepEqual(each('exposure'), [EXPOSURE_MAX - 2, EXPOSURE_MIN]);
});

test('a step leaves a camera on Auto alone', () => {
    have({exposure: -6}, {exposure: -6, exposure_mode: 'AUTO'});
    store.dispatch(stepExposure(cameras(), -1));
    assert.deepEqual([each('exposure'), each('exposure_mode')], [[-7, -6], ['MANUAL', 'AUTO']]);
});

test('back on Manual, a camera has the exposure it had before Auto', () => {
    have({exposure: -9});
    store.dispatch(editCameras(cameras(), {exposure_mode: 'AUTO'}));
    store.dispatch(editCameras(cameras(), {exposure_mode: 'MANUAL'}));
    assert.deepEqual([each('exposure'), each('exposure_mode')], [[-9], ['MANUAL']]);
});

test('quarter turns go all the way round, to either side', () => {
    have({rotation: -1}, {rotation: 1});
    const turns = [1, 2, 3, 4].map(() => { store.dispatch(rotateCameras(cameras(), 1)); return each('rotation'); });
    assert.deepEqual(turns, [[0, 2], [1, -1], [2, 0], [-1, 1]]);
    store.dispatch(rotateCameras(cameras(), -1));
    assert.deepEqual(each('rotation'), [2, 0]);
});

test('real-time processing takes in all of them, and leaves all out when it had them all', () => {
    have({}, {}, {});
    store.dispatch(cameraRealtimeToggled('usb1'));
    const inRealtime = () => cameras().map(({realtimeEnabled}) => realtimeEnabled);
    store.dispatch(toggleRealtime(cameras()));
    assert.deepEqual(inRealtime(), [true, true, true]);
    store.dispatch(toggleRealtime(cameras()));
    assert.deepEqual(inRealtime(), [false, false, false]);
});

test('cameras that differ have no value in common', () => {
    have({exposure: -6}, {exposure: -7});
    assert.equal(commonValue(cameras(), ({desiredConfig}) => desiredConfig.exposure), undefined);
    assert.equal(commonValue(cameras(), isAutoExposed), false);
    assert.equal(commonValue([], isAutoExposed), undefined);
});
