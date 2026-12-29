import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';
import {store} from '@/store';
import {calibrationModeClosed, calibrationModeOpened} from '@/store/slices/calibration-mode';
import {connectChosenCameras, realtimeStartsWithCamerasSet} from '@/store/slices/realtime';
import {cameraErrorCleared, cameraSelectionToggled} from '.';
import {connectCameras, detectCameras} from './cameras-thunks';

Object.assign(globalThis, {localStorage: {getItem: () => null, setItem: () => undefined}});

const found = [{camera_id: 'usb0', index: 0, name: 'Camera', vendor_id: 1, product_id: 2, supported_modes: [], usb_version: null}];
let sent: string[] = [], detected: Response, connected: Response;
beforeEach(() => {
    store.dispatch(detectCameras.fulfilled([], 'none', undefined));
    store.dispatch(cameraErrorCleared());
    store.dispatch(calibrationModeClosed());
    store.dispatch(realtimeStartsWithCamerasSet(true));
    sent = [];
    detected = new Response(JSON.stringify({cameras: found}), {status: 200});
    connected = new Response('{"camera_configs": {}}', {status: 200});
    globalThis.fetch = async (input, init) => {
        const path = new URL(String(input)).pathname;
        sent.push(path);
        if (path.endsWith('/detect')) return detected;
        if (path.endsWith('/group/apply')) return connected.clone();
        return new Response(path.endsWith('/realtime/apply') ? JSON.stringify({pipeline_id: 'live', camera_group_id: 'group',
            resolved_config: JSON.parse(String(init?.body)).realtimeConfig}) : 'null', {status: 200});
    };
});

const applied = () => sent.filter(path => path.endsWith('/apply'));

test('cameras that nobody has looked for yet are detected before they are connected', async () => {
    await store.dispatch(connectCameras());
    assert.deepEqual(sent, ['/skellycam/camera/detect', '/skellycam/camera/group/apply']);
    sent = [];
    await store.dispatch(connectCameras());
    assert.deepEqual(sent, ['/skellycam/camera/group/apply']);
});

test('when detecting fails, that is the error to show', async () => {
    detected = new Response('{"detail": "no driver"}', {status: 500, statusText: 'no driver'});
    await store.dispatch(connectCameras());
    assert.deepEqual(sent, ['/skellycam/camera/detect']);
    assert.match(store.getState().cameras.error ?? '', /detect/i);
});

test('real-time processing starts on the cameras as soon as they are connected, and not without them', async () => {
    await store.dispatch(connectChosenCameras());
    assert.deepEqual(applied(), ['/skellycam/camera/group/apply', '/freemocap/realtime/apply']);
    sent = [];
    connected = new Response('{"detail": "Could not start 1 camera(s)"}', {status: 500});
    await store.dispatch(connectChosenCameras());
    assert.deepEqual(sent, ['/skellycam/camera/group/apply']);
    assert.match(store.getState().cameras.error ?? '', /Could not start/);
});

test('without "Start Real-time processing" the cameras are only connected', async () => {
    store.dispatch(realtimeStartsWithCamerasSet(false));
    await store.dispatch(connectChosenCameras());
    assert.deepEqual(applied(), ['/skellycam/camera/group/apply']);
});

test('the calibration view tracks the board by itself, so connecting starts nothing there', async () => {
    store.dispatch(calibrationModeOpened({realtimeWasOn: false}));
    await store.dispatch(connectChosenCameras());
    assert.deepEqual(applied(), ['/skellycam/camera/group/apply']);
});

test('a camera that is checked again takes part in real-time processing again', async () => {
    await store.dispatch(connectCameras());
    const chosen = () => store.getState().cameras.cameras.map(({selected, realtimeEnabled}) => [selected, realtimeEnabled]);
    assert.deepEqual(chosen(), [[true, true]]);
    store.dispatch(cameraSelectionToggled('usb0'));
    assert.deepEqual(chosen(), [[false, false]]);
    store.dispatch(cameraSelectionToggled('usb0'));
    assert.deepEqual(chosen(), [[true, true]]);
});
