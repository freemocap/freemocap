import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {Provider} from 'react-redux';
import {ServerContext, type ServerContextValue} from '@/services/server/server-context';
import {store} from '@/store';
import {cameraPanelToggled, type CameraPanelView} from '@/store/slices/camera-panel';
import {cameraDesiredConfigUpdated, cameraRealtimeToggled, cameraSelectionToggled, cameraSettingsSent, detectCameras} from '@/store/slices/cameras';
import {type Camera, type CameraConfig, type CaptureMode, createDefaultCameraConfig} from '@/store/slices/cameras/cameras-types';
import {serverDisconnected, serverStateReceived} from '@/store/slices/connection/connection-slice';
import {CameraPanel} from './CameraPanel';

Object.assign(globalThis, {localStorage: {getItem: () => null, setItem: () => undefined, removeItem: () => undefined}});

const HD: CaptureMode[] = [{width: 1280, height: 720, framerates: [15, 30]}, {width: 1920, height: 1080, framerates: [15]}, {width: 640, height: 480, framerates: [15, 30]}];
const camera = (index: number, name: string, extra: Partial<Camera> = {}, changes: Partial<CameraConfig> = {}): Camera => {
    const config = {...createDefaultCameraConfig(`usb${index}`, index, name), exposure: -6, ...changes};
    return {id: `usb${index}`, index, name, actualConfig: config, desiredConfig: config, hasConfigMismatch: false, connectionStatus: 'available',
        selected: index < 2, realtimeEnabled: true, deviceInfo: {usbVersion: 'USB 3', supportedModes: HD}, ...extra};
};
const capture = camera(4, 'Cam Link 4K', {deviceInfo: {usbVersion: 'USB 3', supportedModes: [{width: 3840, height: 2160, framerates: [29]}]}},
    {resolution: {width: 3840, height: 2160}, framerate: 29});
/** The server has a group of the first two cameras. */
const connect = (isRecording = false) => store.dispatch(serverStateReceived({server_pid: 1, state: {realtime_pipelines: [], camera_groups: {ff06fc: {
    id: 'ff06fc', backend: 'python', alive: true, paused: false, recording_in_progress: isRecording, cameras: {},
    configs: Object.fromEntries(store.getState().cameras.cameras.slice(0, 2).map(({id, desiredConfig}) => [id, desiredConfig])),
}}}}));
const edit = (cameraId: string, config: Partial<CameraConfig>) => store.dispatch(cameraDesiredConfigUpdated({cameraId, config}));

const server = {isConnected: true, setLightMeasured: () => undefined, imageLight: {subscribe: () => () => undefined, get: () => undefined}} as unknown as ServerContextValue;
const html = () => renderToStaticMarkup(<Provider store={store}><ServerContext.Provider value={server}><CameraPanel/></ServerContext.Provider></Provider>);
/** What stands there to read: without the lists that open on a click. */
const text = (markup = html()) => markup.replace(/<select.*?<\/select>/gs, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const part = (label: string) => html().match(new RegExp(`<section[^>]*aria-label="${label}".*?</section>`, 's'))?.[0] ?? '';
/** The label of everything that can be used right now. */
const usable = () => [...html().matchAll(/<(?:select|input)\b([^>]*)>|<button\b([^>]*)>(.*?)<\/button>/gs)]
    .map(([, field, button, content]) => [field ?? button, content ?? ''])
    .filter(([attributes]) => !/ disabled=""/.test(attributes))
    .map(([attributes, content]) => attributes.match(/aria-label="([^"]*)"/)?.[1] ?? text(content));

beforeEach(() => {
    store.dispatch(serverDisconnected());
    store.dispatch(detectCameras.fulfilled([], 'none', undefined));
    store.dispatch(detectCameras.fulfilled([camera(0, 'USB Camera'), camera(1, 'A68-1600W'), camera(2, 'USB Camera'), capture], 'found', undefined));
    const {view} = store.getState().cameraPanel;
    const start: CameraPanelView = {groupOpen: true, availableOpen: true, histograms: false, details: false};
    for (const name of Object.keys(start) as (keyof CameraPanelView)[]) if (view[name] !== start[name]) store.dispatch(cameraPanelToggled(name));
});

test('before connecting, every camera is available and a small button opens the checked ones', () => {
    assert.equal(part('Camera group'), '');
    assert.match(text(), /^Cameras Histogram Details Available cameras 30 fps Detect Connect 0 USB Camera USB 3 1280×720 0° 1 A68-1600W USB 3 .* used in real-time processing too Camera backend$/);
    assert.match(html(), /title="Connect 2 cameras"[^>]*>Connect<\/button>/);
    assert.ok(usable().includes('Use camera 4'));
});

test('without any camera it says so and offers to connect, which looks again', () => {
    store.dispatch(detectCameras.fulfilled([], 'none', undefined));
    assert.match(text(), /Available cameras Detect Connect No cameras detected Camera backend$/);
    assert.ok(usable().includes('Connect'));
});

test('with no camera checked there is nothing to connect', () => {
    store.dispatch(cameraSelectionToggled('usb0')); store.dispatch(cameraSelectionToggled('usb1'));
    assert.ok(!usable().includes('Connect'));
});

test('connected, the group has its cameras and the other ones stay below it', () => {
    connect();
    assert.match(text(part('Camera group')), /^Camera group ff06fc 30 fps Exposure for all Recommend Auto Manual −6 0 USB Camera USB 3 Auto −6 1280×720 0° 1 A68-1600W USB 3 Auto −6 1280×720 0°$/);
    assert.match(text(part('Available cameras')), /^Available cameras Detect 2 USB Camera USB 3 1280×720 0° 4 Cam Link 4K USB 3 3840×2160 0°$/);
    assert.doesNotMatch(text(), /Custom|Connect|Camera backend/);
});

test('the group shows the exposure all have, and says so when they differ', () => {
    connect();
    edit('usb1', {exposure: -8});
    assert.match(text(part('Camera group')), /Auto Manual mixed 0 USB Camera/);
    edit('usb0', {exposure_mode: 'AUTO'}); edit('usb1', {exposure_mode: 'AUTO'});
    assert.match(html(), /aria-label="Exposure of all cameras" class="exposure-control is-auto"/);
});

test('cameras and resolutions wait for "Update group", which says what it will do', () => {
    connect();
    store.dispatch(cameraSelectionToggled('usb2'));
    edit('usb0', {resolution: {width: 640, height: 480}});
    assert.match(text(part('Camera group')), /1 camera to add, 1 new resolution\. The cameras restart\. Update group$/);
    assert.ok(usable().includes('Update group'));
});

test('a checked camera that the group cannot run is named, and nothing is sent', () => {
    connect();
    store.dispatch(cameraSelectionToggled('usb4'));
    assert.match(text(part('Camera group')), /Camera 4 has no 30 fps at 3840×2160\. Update group$/);
    assert.ok(!usable().includes('Update group'));
});

test('a group without any checked camera cannot be updated', () => {
    connect();
    store.dispatch(cameraSelectionToggled('usb0')); store.dispatch(cameraSelectionToggled('usb1'));
    assert.match(text(part('Camera group')), /No camera is checked\. Update group$/);
    assert.ok(!usable().includes('Update group'));
});

test('a resolution without the frame rate of the group cannot be picked, and says which it has', () => {
    connect();
    const list = html().match(/<select aria-label="Resolution of camera 0".*?<\/select>/s)![0];
    assert.match(list, /<option value="1280×720" selected="">1280×720<\/option><option value="1920×1080" disabled="">1920×1080 {2}\(only 15 fps\)<\/option><option value="640×480">640×480<\/option>/);
});

test('a capture card is listed with 29 fps and runs at 29.97, which is one rate and not two', () => {
    store.dispatch(detectCameras.fulfilled([], 'none', undefined));
    store.dispatch(detectCameras.fulfilled([{...capture, desiredConfig: {...capture.desiredConfig, framerate: 29.97003}}], 'found', undefined));
    connect();
    assert.match(text(part('Camera group')), /^Camera group ff06fc 29\.97 fps /);
    assert.match(html(), /<option value="29\.97" selected="">29\.97 fps<\/option><\/select>/);
    assert.doesNotMatch(html(), />29 fps<|\(only/);
});

test('the lightning bolt says that it counts from the next start', () => {
    connect();
    store.dispatch(cameraRealtimeToggled('usb1'));
    const hints = [...html().matchAll(/aria-label="Real-time processing of camera (\d)" title="([^"]*)"/g)].map(([, index, title]) => [index, title]);
    assert.deepEqual(hints.slice(0, 2), [['0', 'Used when real-time processing starts. Click to leave it out'], ['1', 'Left out when real-time processing starts. Click to use it']]);
    store.dispatch(cameraPanelToggled('groupOpen'));
    assert.match(html(), /title="1 of 2 chosen for real-time processing"/);
});

test('while the cameras restart they stay in sight, and there is nothing to click twice', () => {
    connect();
    store.dispatch(cameraSettingsSent({edits: {}, restarting: ['usb0', 'usb1'], recommending: []}));
    store.dispatch(serverStateReceived({server_pid: 1, state: {realtime_pipelines: [], camera_groups: {}}}));
    assert.match(text(part('Camera group')), /0 USB Camera .* 1 A68-1600W .* Restarting the cameras…$/);
    assert.doesNotMatch(text(), /Connect|Update group/);
});

test('while recording, only the view and real-time processing can be changed, and the rest says why', () => {
    connect(true);
    store.dispatch(cameraPanelToggled('details'));
    assert.deepEqual([...new Set(usable())].sort(), ['Available cameras', 'Camera group', 'Details', 'Histogram',
        'Real-time processing of camera 0', 'Real-time processing of camera 1']);
    assert.match(html(), /aria-label="Darker, camera 0" title="Stop the recording first" disabled=""/);
});

test('collapsed, the group says what it is and keeps everything that is for all cameras', () => {
    connect();
    store.dispatch(cameraRealtimeToggled('usb1'));
    store.dispatch(cameraPanelToggled('groupOpen')); store.dispatch(cameraPanelToggled('availableOpen'));
    assert.match(text(), /^Cameras Histogram Details Camera group ff06fc 30 fps 2 cameras 1 1280×720 Auto −6 Available cameras 2 Detect$/);
    for (const name of ['Pause streaming', 'Close all cameras', 'Frame rate of the group', 'Recommend exposure for all cameras', 'Darker, all cameras']) {
        assert.ok(usable().includes(name), name);
    }
});

test('Details adds what is rarely needed', () => {
    connect();
    store.dispatch(cameraPanelToggled('details'));
    assert.match(text(part('Available cameras')), /4 Cam Link 4K USB 3 Auto −6 3840×2160 0° 29 fps MJPG$/);
    assert.match(text(), /Camera backend Reset settings$/);
    assert.ok(usable().includes('Copy settings of camera 0 to the others'));
});

test('a camera that reports nothing about itself can be used all the same', () => {
    store.dispatch(detectCameras.fulfilled([], 'none', undefined));
    store.dispatch(detectCameras.fulfilled([camera(0, 'Camera', {deviceInfo: {}})], 'found', undefined));
    connect();
    assert.match(text(part('Camera group')), /0 Camera USB \? Auto −6 1280×720 0°$/);
    assert.match(html(), /<option value="1920×1080">1920×1080<\/option>/);
});
