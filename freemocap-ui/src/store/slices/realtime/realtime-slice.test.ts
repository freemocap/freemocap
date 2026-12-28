import assert from 'node:assert/strict';
import {test} from 'node:test';
import {store} from '@/store';
import {serverStateReceived} from '@/store/slices/connection/connection-slice';

Object.assign(globalThis, {localStorage: {getItem: () => null, setItem: () => undefined, removeItem: () => undefined}});

test('a pipeline that has stopped is not reported as connected', () => {
    const report = (alive: boolean) => {
        store.dispatch(serverStateReceived({server_pid: 1, state: {camera_groups: {},
            realtime_pipelines: [{id: 'live', camera_group_id: 'group1', camera_ids: ['usb0'], alive}]}}));
        const {isConnected, pipelineId} = store.getState().realtime;
        return [isConnected, pipelineId];
    };
    assert.deepEqual(report(true), [true, 'live']);
    assert.deepEqual(report(false), [false, null]);
});
