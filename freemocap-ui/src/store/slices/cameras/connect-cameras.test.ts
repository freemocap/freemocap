import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';
import {store} from '@/store';
import {cameraErrorCleared} from '.';
import {connectCameras, detectCameras} from './cameras-thunks';

Object.assign(globalThis, {localStorage: {getItem: () => null, setItem: () => undefined}});

const found = [{camera_id: 'usb0', index: 0, name: 'Camera', vendor_id: 1, product_id: 2, supported_modes: [], usb_version: null}];
let sent: string[] = [], detected: Response;
beforeEach(() => {
    store.dispatch(detectCameras.fulfilled([], 'none', undefined));
    store.dispatch(cameraErrorCleared());
    sent = [];
    detected = new Response(JSON.stringify({cameras: found}), {status: 200});
    globalThis.fetch = async input => {
        const path = new URL(String(input)).pathname;
        sent.push(path);
        return path.endsWith('/detect') ? detected : new Response('{"camera_configs": {}}', {status: 200});
    };
});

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
