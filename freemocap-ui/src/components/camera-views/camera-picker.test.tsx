import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {Provider} from 'react-redux';
import {store} from '@/store';
import {calibrationModeClosed, calibrationModeOpened} from '@/store/slices/calibration-mode';
import {camerasConnectOrUpdate, detectCameras} from '@/store/slices/cameras/cameras-thunks';
import {createDefaultCameraConfig, type Camera} from '@/store/slices/cameras/cameras-types';
import {serverDisconnected} from '@/store/slices/connection/connection-slice';
import {applyRealtimePipeline} from '@/store/slices/realtime';
import {defaultRealtimePipelineConfig} from '@/store/slices/realtime/realtime-types';
import {CameraPicker} from './CameraPicker';

Object.assign(globalThis, {localStorage: {getItem: () => null, setItem: () => undefined}});

const camera = (index: number, extra: Partial<Camera> = {}): Camera => {
    const config = createDefaultCameraConfig(`usb${index}`, index, 'USB Camera');
    return {id: `usb${index}`, index, name: 'USB Camera', actualConfig: config, desiredConfig: config, hasConfigMismatch: false,
        connectionStatus: 'available', selected: true, realtimeEnabled: true, deviceInfo: {usbVersion: 'USB 2'}, ...extra};
};
const detect = (...cameras: Camera[]) => store.dispatch(detectCameras.fulfilled(cameras, 'detect', undefined));
const html = () => renderToStaticMarkup(<Provider store={store}><CameraPicker/></Provider>);
const plain = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
/** Everything with a box to check: what it says, and whether it is checked. */
const boxes = () => (html().match(/<label.*?<\/label>/gs) ?? []).map(label => [plain(label), / checked=""/.test(label)]);
const button = () => plain(html().match(/<button.*?<\/button>/s)?.[0] ?? '');

beforeEach(() => {
    store.dispatch(serverDisconnected());
    store.dispatch(calibrationModeClosed());
    detect();
});

test('every detected camera has its place, named and checked as in the camera list', () => {
    detect(camera(5), camera(0), camera(2, {name: 'Cam Link 4K', selected: false, deviceInfo: {}}));
    assert.deepEqual(boxes(), [
        ['Camera 0 USB Camera USB 2', true], ['Camera 2 Cam Link 4K', false], ['Camera 5 USB Camera USB 2', true],
        ['Start Real-time processing', true],
    ]);
    assert.equal(button(), 'Connect');
});

test('without any camera it says so, and Connect looks again', () => {
    assert.match(plain(html()), /^No cameras detected Connect Start Real-time processing$/);
});

test('it is connecting until the images are there, also when real-time processing opens the cameras', () => {
    detect(camera(0));
    store.dispatch(detectCameras.pending('detect', undefined));
    assert.equal(button(), 'Connect', 'looking for cameras does not connect them');
    detect(camera(0));
    store.dispatch(camerasConnectOrUpdate.pending('connect', undefined));
    assert.equal(button(), 'Connecting…');
    store.dispatch(camerasConnectOrUpdate.rejected(new Error('no signal'), 'connect', undefined));
    assert.equal(button(), 'Connect');
    store.dispatch(applyRealtimePipeline.pending('apply', defaultRealtimePipelineConfig));
    assert.equal(button(), 'Connecting…');
    store.dispatch(applyRealtimePipeline.rejected(new Error('no signal'), 'apply', defaultRealtimePipelineConfig));
    detect();
    detect(camera(0, {connectionStatus: 'connected'}));
    assert.equal(button(), 'Connecting…', 'connected, but nothing to see yet');
});

test('the calibration view tracks the board anyway, so it has no box for real-time processing', () => {
    detect(camera(0));
    store.dispatch(calibrationModeOpened({realtimeWasOn: false}));
    assert.deepEqual(boxes(), [['Camera 0 USB Camera USB 2', true]]);
    assert.equal(button(), 'Connect');
});
