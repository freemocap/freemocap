import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';
import type {ReactElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Provider} from 'react-redux';
import {store} from '@/store';
import {cameraDesiredConfigUpdated} from '@/store/slices/cameras/cameras-slice';
import {cameraSettingsSent, detectCameras} from '@/store/slices/cameras/cameras-thunks';
import {type Camera, type CameraConfig, createDefaultCameraConfig} from '@/store/slices/cameras/cameras-types';
import {serverDisconnected, serverStateReceived} from '@/store/slices/connection/connection-slice';
import {ExposureControl, exposureTime, RecommendButton} from './ExposureControl';

Object.assign(globalThis, {localStorage: {getItem: () => null, setItem: () => undefined, removeItem: () => undefined}});

const configs: Record<string, CameraConfig> = Object.fromEntries([0, 1].map(index =>
    [`usb${index}`, {...createDefaultCameraConfig(`usb${index}`, index, 'USB Camera'), exposure: -6}]));
const report = (change: Partial<CameraConfig> = {}, isRecording = false) => store.dispatch(serverStateReceived({server_pid: 1, state: {realtime_pipelines: [],
    camera_groups: {ff06fc: {id: 'ff06fc', backend: 'python', alive: true, paused: false, recording_in_progress: isRecording, cameras: {},
        configs: {...configs, usb0: {...configs.usb0, ...change}}}}}}));
const edit = (cameraId: string, config: Partial<CameraConfig>) => store.dispatch(cameraDesiredConfigUpdated({cameraId, config}));
const cameras = (): Camera[] => store.getState().cameras.cameras;
const html = (element: ReactElement) => renderToStaticMarkup(<Provider store={store}>{element}</Provider>);
/** What stands there to read: without the list that opens on a click. */
const text = (element: ReactElement) => html(element).replace(/<select.*?<\/select>/gs, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

beforeEach(() => {
    store.dispatch(serverDisconnected());
    store.dispatch(detectCameras.fulfilled([], 'none', undefined));
    report();
});

test('a camera is on Auto or on Manual, and shows the exposure it has on Manual either way', () => {
    const one = () => <ExposureControl cameras={[cameras()[0]]} who="camera 0" hasWord/>;
    assert.equal(text(one()), 'Auto Manual −6');
    assert.match(html(one()), /class="exposure-control is-manual"/);
    edit('usb0', {exposure_mode: 'AUTO'});
    assert.equal(text(one()), 'Auto Manual −6');
    assert.match(html(one()), /class="exposure-control is-auto"/);
});

test('several cameras show the exposure they have in common, and say so when they differ', () => {
    const all = () => <ExposureControl cameras={cameras()} who="all cameras"/>;
    assert.equal(text(all()), 'Auto −6');
    edit('usb1', {exposure: -8});
    assert.equal(text(all()), 'Auto mixed');
    edit('usb1', {exposure_mode: 'AUTO'});
    assert.match(html(all()), /class="exposure-control"/, 'neither half is the one in effect');
});

test('while recording nothing can be changed, and everything says why', () => {
    report({}, true);
    for (const element of [<ExposureControl cameras={cameras()} who="all cameras" hasWord/>, <RecommendButton cameras={cameras()} who="all cameras"/>]) {
        const controls = html(element).match(/<(button|select)\b[^>]*>/g)!;
        assert.ok(controls.every(control => / disabled=""/.test(control)), controls.join('\n'));
        assert.match(html(element), /title="Stop the recording first"/);
    }
});

test('while the server tries the exposures, the camera shows the one it is at', () => {
    store.dispatch(cameraSettingsSent({edits: {}, restarting: [], recommending: ['usb0']}));
    report({exposure: -11});
    assert.equal(text(<ExposureControl cameras={[cameras()[0]]} who="camera 0"/>), 'Auto −11');
    assert.match(html(<RecommendButton cameras={[cameras()[0]]} who="camera 0"/>), /aria-busy="true"/);
    assert.match(html(<RecommendButton cameras={[cameras()[1]]} who="camera 1"/>), /aria-busy="false" disabled="" title="Recommend is trying the exposures"/);
});

test('an exposure also says how long the image takes', () => {
    assert.deepEqual([-13, -7, -6, -5].map(exposureTime), ['0.1 ms', '7.8 ms', '16 ms', '31 ms']);
});
