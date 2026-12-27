import assert from 'node:assert/strict';
import {test} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {Provider} from 'react-redux';
import {store} from '@/store';
import {camerasConnectOrUpdate, detectCameras} from '@/store/slices/cameras/cameras-thunks';
import {createDefaultCameraConfig, type Camera} from '@/store/slices/cameras/cameras-types';
import CameraEmptyState from './camerasEmptyState';

Object.assign(globalThis, {localStorage: {getItem: () => null, setItem: () => undefined}});

const config = createDefaultCameraConfig('a', 0, 'Camera');
const camera = (connectionStatus: Camera['connectionStatus']): Camera => ({id: 'a', index: 0, name: 'Camera', actualConfig: config,
    desiredConfig: config, hasConfigMismatch: false, connectionStatus, selected: true, realtimeEnabled: true, deviceInfo: {}});
const buttons = () => renderToStaticMarkup(<Provider store={store}><CameraEmptyState/></Provider>)
    .match(/<button.*?<\/button>/g)?.map(button => button.replace(/<[^>]+>/g, '')) ?? [];

test('the camera view offers to connect cameras until they are connected', () => {
    assert.deepEqual(buttons(), ['Connect Cameras']);
    store.dispatch(camerasConnectOrUpdate.pending('connect', undefined));
    assert.deepEqual(buttons(), ['Connecting…']);
    store.dispatch(camerasConnectOrUpdate.rejected(new Error('no signal'), 'connect', undefined));
    assert.deepEqual(buttons(), ['Connect Cameras']);
    store.dispatch(detectCameras.fulfilled([camera('connected')], 'detect', undefined));
    assert.deepEqual(buttons(), [], 'only their first image is still missing');
});
