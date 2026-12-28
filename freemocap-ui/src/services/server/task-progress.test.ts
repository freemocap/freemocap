import assert from 'node:assert/strict';
import {after, beforeEach, test} from 'node:test';
import {store} from '@/store';
import {calibrationErrorCleared, calibrationLoadedFromBundle} from '@/store/slices/calibration/calibration-slice';
import type {LoadedCalibration} from '@/store/slices/calibration/calibration-types';
import {applyTaskSnapshot} from './task-progress';
import type {TaskRegistrySnapshot} from './transport/message-contract';

const recording = {base_directory: '/r', recording_name: 'walk', full_path: '/r/walk'};
const calibration: LoadedCalibration = {path: '/r/walk/walk_camera_calibration.toml', mtimeMs: 1, cameras: [], metadata: {
    board: {squares_x: 7, squares_y: 5, square_length_mm: 58, marker_length_ratio: .8, aruco_dictionary_enum: 2, aruco_marker_length_mm: 46.4},
    reprojection_error_px: .4, camera_reprojection_errors: [], camera_shared_views: [], camera_pair_shared_views: [],
    initial_cost: 0, final_cost: .4, n_iterations: 0, solver_time_seconds: 1, n_observations_used: 1, n_observations_rejected: 0,
    aligned: false, solver_method: null, recording_info: null, alignment_method: null, alignment_recording_id: null,
    alignment_result: null, transformation_history: [],
}};
const original = globalThis.fetch;
const settled = () => new Promise(resolve => setTimeout(resolve, 5));
let busy = false, asked: string[] = [], revision = 0;

function jobs(status: 'running' | 'complete' | 'failed' | 'cancelled', annotating: boolean, task_type: 'calibration' | 'mocap' = 'calibration',
    task_id = `${task_type} job`): void {
    busy = annotating;
    const snapshot: TaskRegistrySnapshot = {
        server_instance_id: '00000000-0000-4000-8000-00000000000a', revision: ++revision,
        recording_owners: annotating ? [{recording, operation: 'calibration', owner_id: 'job'}] : [],
        tasks: [{task_id, revision, task_type, status, recording, operations: [], timing: null, cameras: [],
            progress: {phase: status === 'running' ? 'running_solver' : status === 'cancelled' ? 'failed' : status, progress_fraction: null,
                detail: status === 'cancelled' ? 'Stopped by user' : status === 'failed' ? 'No board' : ''},
            created_at: '2026-12-26T00:00:00Z', updated_at: '2026-12-26T00:00:00Z'}],
    } as unknown as TaskRegistrySnapshot;
    applyTaskSnapshot(snapshot, store.getState().pipelines, store.dispatch);
}

beforeEach(() => {
    asked = [];
    store.dispatch(calibrationLoadedFromBundle(null));
    globalThis.fetch = async input => {
        const {pathname} = new URL(String(input));
        asked.push(pathname);
        if (pathname === '/freemocap/calibration/files') return new Response(JSON.stringify({recording_path: calibration.path}));
        if (pathname === '/freemocap/calibration/content') return new Response(JSON.stringify(calibration));
        if (pathname.startsWith('/freemocap/recordings/walk') && busy) return new Response(
            JSON.stringify({code: 'recording_busy'}), {status: 409});
        return new Response('{}', {status: 404});
    };
});
after(() => {globalThis.fetch = original;});

test('a calibration that was finished before this window connected changes nothing here', async () => {
    jobs('complete', false);
    await settled();
    assert.ok(!asked.some(path => path.startsWith('/freemocap/calibration/')), 'what the server uses is asked for elsewhere');
    // One that began and ended between two messages is new, though this window never saw it run.
    jobs('complete', false, 'calibration', 'second job');
    await settled();
    assert.equal(asked.filter(path => path === '/freemocap/calibration/content').length, 1);
});

test('a finished calibration is loaded while its videos are still being annotated, and only once', async () => {
    jobs('running', true);
    await settled();
    assert.equal(store.getState().calibration.loadedCalibration, null);
    jobs('complete', true);
    await settled();
    assert.equal(store.getState().calibration.loadedCalibration?.path, calibration.path);
    assert.equal(store.getState().calibration.error, null);
    assert.ok(!asked.some(path => path.includes('/recordings/')), 'the rest of the recording is still being written');
    const loads = () => asked.filter(path => path === '/freemocap/calibration/content').length;
    assert.equal(loads(), 1);
    jobs('complete', false);
    await settled();
    assert.equal(loads(), 1);
    assert.ok(asked.some(path => path.includes('/recordings/')), 'now the recording as a whole can be read again');
});

test('a calibration that was cancelled is no error, one that failed is', () => {
    for (const [ending, error] of [['cancelled', null], ['failed', 'No board']] as const) {
        store.dispatch(calibrationErrorCleared());
        jobs('running', false, 'calibration', `${ending} job`);
        jobs(ending, false, 'calibration', `${ending} job`);
        assert.equal(store.getState().calibration.error, error);
    }
});
