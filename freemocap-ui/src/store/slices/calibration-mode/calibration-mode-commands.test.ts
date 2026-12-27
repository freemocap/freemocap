import assert from 'node:assert/strict';
import {test, afterEach, beforeEach} from 'node:test';
import {store} from '@/store';
import {CalibrationBoardMode, type LoadedCalibration} from '@/store/slices/calibration/calibration-types';
import {calibrationConfigUpdated, calibrationLoadedFromBundle} from '@/store/slices/calibration/calibration-slice';
import {createDefaultCameraConfig} from '@/store/slices/cameras/cameras-types';
import {serverDisconnected, serverStateReceived} from '@/store/slices/connection/connection-slice';
import type {CaptureSnapshot} from '@/store/slices/connection/connection-types';
import {
    calibrateRecording, loadCalibrationForRecording, restoreCalibrationSelection, setGroundPlane, stopCalibrationRecording,
} from '@/store/slices/calibration/calibration-thunks';
import {taskSnapshotReceived} from '@/store/slices/pipelines/pipelines-slice';
import {applyRealtimePipeline, pipelineConfigUpdated} from '@/store/slices/realtime';
import {defaultRealtimePipelineConfig} from '@/store/slices/realtime/realtime-types';
import {
    cancelCalibration, CalibrationPhase, closeCalibrationMode, openCalibrationMode, selectCalibrationModeOpen, selectCalibrationPhase,
} from '.';

Object.assign(globalThis, {localStorage: {getItem: () => null, setItem: () => undefined}});

interface Sent {method: string; path: string; body: any}
const original = globalThis.fetch;
let sent: Sent[] = [];
const settled = () => new Promise(resolve => setTimeout(resolve, 5));
const applies = () => sent.filter(request => request.path === '/freemocap/realtime/apply').map(request => request.body);

const live = {id: 'live', camera_group_id: 'group', camera_ids: ['0'], alive: true};
const serverSays = (realtime_pipelines: typeof live[], capture: CaptureSnapshot | null = null, server_pid = 1) =>
    store.dispatch(serverStateReceived({server_pid, state: {realtime_pipelines, capture, camera_groups: {group: {
        id: 'group', configs: {'0': createDefaultCameraConfig('0', 0, 'Camera')}, cameras: {}, alive: true, recording_in_progress: capture !== null, paused: false}}}}));

const calibration = (squares: [number, number]): LoadedCalibration => ({path: `C:/calibrations/${squares.join('x')}.toml`, mtimeMs: 1, cameras: [], metadata: {
    board: {squares_x: squares[0], squares_y: squares[1], square_length_mm: 58, marker_length_ratio: .8, aruco_dictionary_enum: 2, aruco_marker_length_mm: 46.4},
    reprojection_error_px: .4, camera_reprojection_errors: [], camera_shared_views: [], camera_pair_shared_views: [],
    initial_cost: 0, final_cost: .4, n_iterations: 0, solver_time_seconds: 1, n_observations_used: 1, n_observations_rejected: 0,
    aligned: false, solver_method: null, recording_info: null, alignment_method: null, alignment_recording_id: null,
    alignment_result: null, transformation_history: [],
}});

beforeEach(() => {
    globalThis.fetch = async (input, init) => {
        const path = new URL(String(input)).pathname, body = init?.body ? JSON.parse(String(init.body)) : undefined;
        sent.push({method: init?.method ?? 'GET', path, body});
        if (path === '/freemocap/realtime/apply') return new Response(JSON.stringify(
            {pipeline_id: 'live', camera_group_id: 'group', resolved_config: body.realtimeConfig}), {status: 200});
        return new Response(path.includes('most-recent') ? 'null' : '{}', {status: 200});
    };
    store.dispatch(serverDisconnected());
    serverSays([]);
    store.dispatch(pipelineConfigUpdated(defaultRealtimePipelineConfig));
    store.dispatch(calibrationConfigUpdated({boardMode: CalibrationBoardMode.AUTO,
        charucoBoard: {squares_x: 5, squares_y: 3, square_length_mm: 61}}));
    store.dispatch(calibrationLoadedFromBundle(null));
    sent = [];
});
afterEach(async () => {
    store.dispatch(closeCalibrationMode());
    await settled();
    globalThis.fetch = original;
});

test('opening the view starts real-time on the board alone, and closing it stops what it started', async () => {
    store.dispatch(openCalibrationMode());
    assert.equal(selectCalibrationModeOpen(store.getState()), true);
    await settled();
    assert.deepEqual(applies().map(body => body.boardOnly), [true]);
    assert.equal(applies()[0].realtimeConfig.camera_node_config.skeleton_tracking_enabled, true, 'the settings go along as they are');
    assert.equal(store.getState().realtime.pipelineConfig.camera_node_config.skeleton_tracking_enabled, true);
    store.dispatch(closeCalibrationMode());
    await settled();
    assert.equal(selectCalibrationModeOpen(store.getState()), false);
    assert.deepEqual([sent.at(-1)!.method, sent.at(-1)!.path], ['DELETE', '/freemocap/realtime/pipelines']);
});

test('real-time that was on before goes back to the user\'s own settings', async () => {
    serverSays([live]);
    store.dispatch(openCalibrationMode());
    await settled();
    store.dispatch(closeCalibrationMode());
    await settled();
    assert.deepEqual(applies().map(body => body.boardOnly), [true, false]);
    assert.deepEqual(applies().map(body => body.realtimeCameraIds), [null, ['0']], 'every camera has to be calibrated');
    assert.ok(!sent.some(request => request.method === 'DELETE'));
});

let revision = 100;
const job = (id: string, status: 'running' | 'complete' | 'cancelled', extra: {task_type?: 'mocap'; drawn?: number} = {}) => ({
    task_id: id, revision: 1, task_type: extra.task_type ?? 'calibration' as const, status, operations: [], timing: null,
    cameras: extra.drawn === undefined ? [] : [{node_id: `${id}:0`, camera_id: '0', progress: {
        phase: extra.drawn < 1 ? 'processing_images' : 'complete', progress_fraction: extra.drawn, detail: ''}}],
    recording: {base_directory: '/r', recording_name: id, full_path: `/r/${id}`},
    progress: {phase: {running: 'running_solver', complete: 'complete', cancelled: 'failed'}[status], progress_fraction: null, detail: ''},
    created_at: '2026-12-26T00:00:00Z', updated_at: '2026-12-26T00:00:00Z',
});
const registry = (...tasks: ReturnType<typeof job>[]) => (
    {server_instance_id: '00000000-0000-4000-8000-000000000009', revision: ++revision, recording_owners: [], tasks});
const jobs = (...tasks: ReturnType<typeof job>[]) => store.dispatch(taskSnapshotReceived(registry(...tasks)));
const calibrate = (id: string) => {
    store.dispatch(stopCalibrationRecording.fulfilled({success: true, recording_path: `/r/${id}`}, 'stop', undefined));
    jobs(job(id, 'running'));
};

test('a calibration the view has shown leaves the progress panel with it, once its videos are drawn as well', async () => {
    for (const [other, drawn] of [[false, 1], [true, 1], [false, .4]] as const) {
        store.dispatch(openCalibrationMode());
        const rest = other ? [job('mocap', 'running', {task_type: 'mocap'})] : [];
        const id = `calibration-${other}-${drawn}`;
        calibrate(id);
        jobs(job(id, 'complete', {drawn}), ...rest);
        store.dispatch(closeCalibrationMode());
        const {snackbarVisible, dismissedBasePipelineIds} = store.getState().pipelines;
        assert.equal(dismissedBasePipelineIds.includes(id), drawn === 1);
        assert.equal(snackbarVisible, other || drawn < 1, 'the panel stays for what still runs');
        await settled();
        jobs();
    }
});

test('closing the view while it calibrates lets that go on in the progress panel, and opening it again goes on with it', async () => {
    store.dispatch(openCalibrationMode());
    calibrate('walk');
    await settled();
    sent = [];
    store.dispatch(closeCalibrationMode());
    await settled();
    assert.equal(selectCalibrationModeOpen(store.getState()), false);
    assert.ok(sent.every(({path}) => path === '/freemocap/realtime/pipelines'), 'only live tracking of the board ends');
    const {snackbarVisible, dismissedBasePipelineIds} = store.getState().pipelines;
    assert.deepEqual([snackbarVisible, dismissedBasePipelineIds.includes('walk')], [true, false]);
    store.dispatch(openCalibrationMode());
    assert.equal(selectCalibrationPhase(store.getState()), CalibrationPhase.Calibrating);
    store.dispatch(closeCalibrationMode());
    jobs(job('walk', 'complete'));
    store.dispatch(openCalibrationMode());
    assert.equal(selectCalibrationPhase(store.getState()), CalibrationPhase.Ready, 'one that has ended meanwhile is no longer what this is about');
    await settled();
});

test('a calibration cancelled in the view leaves the progress panel with it, unless the server cannot end it', async () => {
    const answer = globalThis.fetch;
    for (const ends of [true, false]) {
        const id = `cancelled-${ends}`;
        globalThis.fetch = async (input, init) => {
            const {pathname} = new URL(String(input));
            if (pathname === `/freemocap/tasks/${id}/cancel`) return new Response('{}', {status: ends ? 200 : 500});
            return pathname === '/freemocap/tasks' ? new Response(JSON.stringify(registry(job(id, 'cancelled')))) : answer(input, init);
        };
        store.dispatch(openCalibrationMode());
        calibrate(id);
        store.dispatch(cancelCalibration());
        assert.equal(selectCalibrationPhase(store.getState()), CalibrationPhase.Ready, 'the next one can be recorded at once');
        await settled();
        const {snackbarVisible, dismissedBasePipelineIds, cancellationError} = store.getState().pipelines;
        assert.deepEqual([dismissedBasePipelineIds.includes(id), snackbarVisible, cancellationError !== null], [ends, !ends, !ends]);
        store.dispatch(closeCalibrationMode());
        jobs();
    }
});

test('the view opens and closes even when the server refuses', async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({detail: 'No cameras'}), {status: 500});
    store.dispatch(openCalibrationMode());
    await settled();
    assert.equal(selectCalibrationModeOpen(store.getState()), true);
    assert.match(store.getState().realtime.error ?? '', /No cameras|calibration/);
    store.dispatch(closeCalibrationMode());
    await settled();
    assert.equal(selectCalibrationModeOpen(store.getState()), false);
});

test('a calibration that is still loading or cannot be read does not keep the board from being tracked', async () => {
    store.dispatch(restoreCalibrationSelection.pending('restore', undefined));
    store.dispatch(openCalibrationMode());
    await settled();
    assert.deepEqual(applies().map(body => [body.boardOnly, body.realtimeConfig.aggregator_config.calibration_toml_path]), [[true, null]]);
    assert.equal(store.getState().realtime.error, null);
    store.dispatch(closeCalibrationMode());
    store.dispatch(serverDisconnected());
    serverSays([]);
    const answer = globalThis.fetch;
    globalThis.fetch = async (input, init) => String(input).includes('most-recent')
        ? new Response(JSON.stringify({detail: 'Invalid TOML'}), {status: 422}) : answer(input, init);
    await settled();
    sent = [];
    store.dispatch(openCalibrationMode());
    await settled();
    assert.deepEqual(applies().map(body => body.boardOnly), [true]);
    assert.equal(store.getState().realtime.error, null);
});

test('without connected cameras the view opens, connects none by itself, and tracks as soon as they are there', async () => {
    store.dispatch(serverDisconnected());
    store.dispatch(serverStateReceived({server_pid: 1, state: {realtime_pipelines: [], camera_groups: {}}}));
    store.dispatch(openCalibrationMode());
    assert.equal(selectCalibrationModeOpen(store.getState()), true);
    assert.equal(store.getState().calibration.error, null);
    store.dispatch(calibrationConfigUpdated({charucoBoard: {squares_x: 9, squares_y: 6, square_length_mm: 30}}));
    await settled();
    assert.deepEqual(applies(), []);
    serverSays([]);
    serverSays([]);
    await settled();
    assert.deepEqual(applies().map(body => [body.boardOnly, body.realtimeConfig.camera_node_config.charuco_board.squares_x]), [[true, 9]]);
});

test('a restarted server tracks the board again for the view that is still open, once', async () => {
    store.dispatch(openCalibrationMode());
    await settled();
    sent = [];
    store.dispatch(serverDisconnected());
    serverSays([], null, 2);
    serverSays([], null, 2);
    await settled();
    assert.deepEqual(applies().map(body => body.boardOnly), [true]);
    for (const untouched of [
        () => serverSays([live], null, 3),
        () => serverSays([], {kind: 'calibration', recording_name: 'walk', recording_path: '/r/walk', started_at: 1}, 4),
        () => { store.dispatch(closeCalibrationMode()); serverSays([], null, 5); },
    ]) {
        await settled();
        sent = [];
        store.dispatch(serverDisconnected());
        untouched();
        await settled();
        assert.deepEqual(applies(), []);
    }
});

test('the view looks for the board that is being held up, not only for the one of the loaded calibration', async () => {
    store.dispatch(calibrationLoadedFromBundle(calibration([7, 5])));
    store.dispatch(openCalibrationMode());
    await settled();
    const auto = applies().at(-1)!.realtimeConfig.camera_node_config;
    assert.deepEqual([auto.charuco_board_mode, auto.charuco_board.squares_x, auto.charuco_board.square_length_mm], ['auto', 7, 61],
        'the last board is the best guess, the square length is the one entered for the next recording');
    store.dispatch(calibrationConfigUpdated({boardMode: CalibrationBoardMode.EXPLICIT,
        charucoBoard: {squares_x: 9, squares_y: 6, square_length_mm: 30}}));
    await settled();
    const entered = applies().at(-1)!;
    assert.equal(entered.boardOnly, true);
    assert.deepEqual([entered.realtimeConfig.camera_node_config.charuco_board_mode,
        entered.realtimeConfig.camera_node_config.charuco_board.squares_x], ['explicit', 9]);
    const requests = applies().length;
    store.dispatch(calibrationConfigUpdated({alignmentMethod: null}));
    await settled();
    assert.equal(applies().length, requests, 'the ground plane has nothing to do with what is tracked');
});

test('a new calibration starts without the manual offset that was meant for the one before', async () => {
    const offset = {matrix: [1, 0, 0, 500, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]};
    store.dispatch(calibrationLoadedFromBundle(calibration([7, 5])));
    store.dispatch(pipelineConfigUpdated({...defaultRealtimePipelineConfig,
        aggregator_config: {...defaultRealtimePipelineConfig.aggregator_config, reference_transform: offset}}));
    serverSays([live]);
    store.dispatch(openCalibrationMode());
    await settled();
    assert.deepEqual(applies().at(-1)!.realtimeConfig.aggregator_config.reference_transform, offset, 'the loaded one is still in use');
    store.dispatch(loadCalibrationForRecording.pending('load', '/r/walk'));
    store.dispatch(loadCalibrationForRecording.fulfilled({...calibration([7, 5]), path: '/r/walk/walk.toml'}, 'load', '/r/walk'));
    await settled();
    assert.equal(applies().at(-1)!.realtimeConfig.aggregator_config.calibration_toml_path, '/r/walk/walk.toml');
    assert.equal(applies().at(-1)!.realtimeConfig.aggregator_config.reference_transform, null);
});

test('setting the ground plane asks the server once, which moves the calibration itself', async () => {
    const offset = {matrix: [1, 0, 0, 500, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]};
    store.dispatch(calibrationLoadedFromBundle(calibration([7, 5])));
    store.dispatch(pipelineConfigUpdated({...defaultRealtimePipelineConfig,
        aggregator_config: {...defaultRealtimePipelineConfig.aggregator_config, reference_transform: offset}}));
    serverSays([live]);
    store.dispatch(openCalibrationMode());
    await settled();
    sent = [];
    const answer = globalThis.fetch, standing = {...calibration([7, 5]), mtimeMs: 2};
    standing.metadata = {...standing.metadata, aligned: true};
    let reply = () => new Response(JSON.stringify({camera_ids: ['0', '1'], calibration: null, kept_calibration: 'It does not fit.'}));
    globalThis.fetch = async (input, init) => {
        const response = await answer(input, init);
        return new URL(String(input)).pathname === '/freemocap/calibration/ground-plane' ? reply() : response;
    };
    await store.dispatch(setGroundPlane());
    assert.equal(store.getState().calibration.keptCalibration, 'It does not fit.');
    assert.deepEqual(store.getState().realtime.pipelineConfig.aggregator_config.reference_transform, offset, 'the calibration in use is the same');
    reply = () => new Response(JSON.stringify({camera_ids: ['0', '1'], calibration: standing, kept_calibration: null}));
    await store.dispatch(setGroundPlane());
    await settled();
    assert.deepEqual(sent.map(({method, path}) => `${method} ${path}`), Array(2).fill('POST /freemocap/calibration/ground-plane'));
    assert.deepEqual(store.getState().calibration.loadedCalibration, standing);
    assert.equal(store.getState().realtime.pipelineConfig.aggregator_config.reference_transform, null);
    reply = () => new Response(JSON.stringify({detail: 'Fewer than two cameras see the board.'}), {status: 409});
    await store.dispatch(setGroundPlane());
    assert.equal(store.getState().calibration.groundPlaneError, 'Fewer than two cameras see the board.');
    assert.equal(store.getState().calibration.error, null, 'it is said once');
    assert.deepEqual(store.getState().calibration.loadedCalibration, standing);
    reply = () => new Response('<html>Bad gateway</html>', {status: 502});
    await store.dispatch(setGroundPlane());
    assert.match(store.getState().calibration.groundPlaneError ?? '', /^HTTP 502/);
    store.dispatch(openCalibrationMode());
    assert.equal(store.getState().calibration.groundPlaneError, null);
});

test('videos calibrated from the view are followed like a recording', async () => {
    store.dispatch(openCalibrationMode());
    store.dispatch(calibrateRecording.pending('calibrate', {recordingPath: '/r/imported'}));
    assert.equal(selectCalibrationPhase(store.getState()), CalibrationPhase.Calibrating);
    jobs(job('imported', 'complete'));
    assert.equal(selectCalibrationPhase(store.getState()), CalibrationPhase.Calibrated);
    store.dispatch(calibrateRecording.rejected(new Error('no videos'), 'calibrate', {recordingPath: '/r/imported'}));
    assert.equal(selectCalibrationPhase(store.getState()), CalibrationPhase.Ready);
    jobs();
});

test('outside the view, live tracking uses the board of the calibration, and recognizes one when there is none', async () => {
    await store.dispatch(applyRealtimePipeline(store.getState().realtime.pipelineConfig));
    let camera = applies().at(-1)!.realtimeConfig.camera_node_config;
    assert.deepEqual([applies().at(-1)!.boardOnly, camera.charuco_board_mode, camera.charuco_board.squares_x], [false, 'auto', 5]);
    store.dispatch(calibrationLoadedFromBundle(calibration([7, 5])));
    await settled();
    camera = applies().at(-1)!.realtimeConfig.camera_node_config;
    assert.deepEqual([camera.charuco_board_mode, camera.charuco_board.squares_x, camera.charuco_board.square_length_mm], ['explicit', 7, 58]);
    const requests = applies().length;
    store.dispatch(calibrationConfigUpdated({charucoBoard: {squares_x: 9, squares_y: 6, square_length_mm: 30}}));
    await settled();
    assert.equal(applies().length, requests, 'the board for the next recording does not touch live tracking');
});
