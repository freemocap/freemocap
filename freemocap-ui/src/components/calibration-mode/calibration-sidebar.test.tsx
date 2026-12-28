import assert from 'node:assert/strict';
import {test, beforeEach} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {Provider} from 'react-redux';
import {MemoryRouter} from 'react-router-dom';
import {store} from '@/store';
import {ServerContext, type ServerContextValue} from '@/services/server/server-context';
import {CalibrationCaptureStore} from '@/services/server/server-helpers/calibration-capture-store';
import {LiveBoardCheck} from '@/services/server/server-helpers/live-board-check';
import {OverlayLayer, type OverlayFrame} from '@/services/server/transport/frame-types';
import type {CalibrationCapture, TaskOperation} from '@/services/server/transport/message-contract';
import {setGroundPlane, startCalibrationRecording, stopCalibrationRecording} from '@/store/slices/calibration';
import {calibrationLoadedFromBundle} from '@/store/slices/calibration/calibration-slice';
import type {CalibrationMetadata, GroundPlaneSet, LoadedCalibration} from '@/store/slices/calibration/calibration-types';
import {calibrationModeOpened} from '@/store/slices/calibration-mode';
import {serverDisconnected, serverStateReceived, wsConnectionChanged} from '@/store/slices/connection/connection-slice';
import {taskSnapshotReceived} from '@/store/slices/pipelines/pipelines-slice';
import {detectCameras} from '@/store/slices/cameras/cameras-thunks';
import {createDefaultCameraConfig, type Camera} from '@/store/slices/cameras/cameras-types';
import {applyRealtimePipeline} from '@/store/slices/realtime';
import {defaultRealtimePipelineConfig} from '@/store/slices/realtime/realtime-types';
import {CalibrationSidebar} from './CalibrationSidebar';
import {CalibrationTitleBar} from './CalibrationTitleBar';

Object.assign(globalThis, {localStorage: {getItem: () => null, setItem: () => undefined}});

const PATH = 'C:\\recordings\\walk_calibration';
const calibrationCapture = new CalibrationCaptureStore();
const boardCheck = new LiveBoardCheck();
const context = {connectedCameraIds: ['a', 'b', 'c'], calibrationCapture, boardCheck} as unknown as ServerContextValue;
const html = (element: React.ReactNode, server = context) => renderToStaticMarkup(<Provider store={store}><MemoryRouter>
    <ServerContext.Provider value={server}>{element}</ServerContext.Provider></MemoryRouter></Provider>);
const text = (element: React.ReactNode) => html(element)
    .replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const markup = () => html(<CalibrationSidebar/>);

const metadata = (errors: number[]): CalibrationMetadata => ({
    board: {squares_x: 7, squares_y: 5, square_length_mm: 58, marker_length_ratio: .8, aruco_dictionary_enum: 2, aruco_marker_length_mm: 46.4},
    reprojection_error_px: .4,
    camera_reprojection_errors: errors.map((median_px, i) => ({camera_id: 'abc'[i], corners: 100, median_px, p90_px: 3 * median_px})),
    camera_shared_views: errors.map((_, i) => ({camera_id: 'abc'[i], frames: 100 + i})),
    camera_pair_shared_views: [{camera_ids: ['a', 'b'], frames: 45}, {camera_ids: ['a', 'c'], frames: 142}, {camera_ids: ['b', 'c'], frames: 152}],
    initial_cost: 0, final_cost: .4, n_iterations: 0, solver_time_seconds: 1, n_observations_used: 1, n_observations_rejected: 0,
    aligned: false, solver_method: null, recording_info: null, alignment_method: null, alignment_recording_id: null,
    alignment_result: null, transformation_history: [],
});
const calibration = (path: string, errors: number[]): LoadedCalibration => ({path, mtimeMs: 1, cameras: [], metadata: metadata(errors)});
const recordingState = () => store.dispatch(serverStateReceived({server_pid: 1, timestamp: 1000, state: {camera_groups: {}, realtime_pipelines: [],
    capture: {kind: 'calibration', recording_name: 'walk_calibration', recording_path: PATH, started_at: 993}}}));
const idleState = () => store.dispatch(serverStateReceived({server_pid: 1, timestamp: 1010, state: {camera_groups: {}, realtime_pipelines: []}}));

beforeEach(() => {
    store.dispatch(serverDisconnected());
    store.dispatch(wsConnectionChanged(true));
    store.dispatch(calibrationModeOpened({realtimeWasOn: true}));
    store.dispatch(calibrationLoadedFromBundle(null));
});

test('ready: one button records, and without a calibration there is no error to show', () => {
    assert.match(text(<CalibrationTitleBar/>), /^Calibration mode Close$/);
    const shown = text(<CalibrationSidebar/>);
    assert.match(shown, /^Record Calibration Cameras Load Board Camera 0 – Camera 1 – Camera 2 – Ground plane Not set Set Ground Plane Automatic while recording Charuco board/,
        'an offset needs a calibration it could move');
    assert.doesNotMatch(shown, /Reprojection|Shared views/);
    store.dispatch(calibrationLoadedFromBundle(calibration('C:\\old.toml', [.4])));
    assert.match(text(<CalibrationSidebar/>), /Current calibration Load File old\.toml Open folder Reprojection error, px Board Median 90th pct\. Camera 0 – – –.*Reference frame offset None Edit…/);
});

const toml = 'C:\\old.toml';
const answer = (changes: Partial<GroundPlaneSet> = {}): GroundPlaneSet => ({camera_ids: ['a', 'b'], calibration: null, kept_calibration: null, ...changes});

test('ready: one click sets the ground plane, of the calibration in use and for the next one', () => {
    const groundPlane = () => /Ground plane (.*) Charuco board/.exec(text(<CalibrationSidebar/>))![1];
    store.dispatch(setGroundPlane.pending('set', undefined));
    assert.match(markup(), /aria-busy="true"[^>]*>Set Ground Plane</);
    store.dispatch(setGroundPlane.fulfilled(answer(), 'set', undefined));
    assert.equal(groundPlane(), 'Set Set Ground Plane Automatic while recording', 'the next one, since there is none in use');
    idleState();
    assert.match(groundPlane(), /^Not set /, 'the server has let go of it');
    store.dispatch(calibrationLoadedFromBundle(calibration(toml, [.4])));
    store.dispatch(setGroundPlane.fulfilled(answer({kept_calibration: 'The calibration in use does not fit the board.'}), 'set', undefined));
    assert.match(groundPlane(), /^Set Set Ground Plane The calibration in use does not fit the board\. Only the next calibration will stand on it\./);
    const standing = calibration(toml, [.4]);
    standing.metadata.aligned = true;
    store.dispatch(setGroundPlane.fulfilled(answer({calibration: standing}), 'set', undefined));
    idleState();
    assert.match(groundPlane(), /^Set Set Ground Plane Automatic/, 'it was saved with the calibration');
});

test('why the ground plane could not be set stands under the button that was clicked, until the next click', () => {
    const groundPlane = () => /Ground plane (.*) Charuco board/.exec(text(<CalibrationSidebar/>))![1];
    store.dispatch(setGroundPlane.rejected(null, 'set', undefined, 'Fewer than two cameras see the board.'));
    assert.match(groundPlane(), /^Not set Set Ground Plane Fewer than two cameras see the board\. Automatic/);
    store.dispatch(setGroundPlane.pending('again', undefined));
    assert.match(groundPlane(), /^Not set Set Ground Plane Automatic/);
});

test('ready: the ground plane of a calibration of other cameras is not the one of these', () => {
    const others = {...calibration(toml, [.4]), cameras: [{id: 'x', index: 7}, {id: 'y', index: 8}]} as unknown as LoadedCalibration;
    others.metadata.aligned = true;
    store.dispatch(calibrationLoadedFromBundle(others));
    const configs = Object.fromEntries(['a', 'b'].map((id, index) => [id, createDefaultCameraConfig(id, index, 'Camera')]));
    store.dispatch(serverStateReceived({server_pid: 1, state: {realtime_pipelines: [], camera_groups: {group: {
        id: 'group', configs, cameras: {}, alive: true, recording_in_progress: false, paused: false}}}}));
    assert.match(text(<CalibrationSidebar/>), /The cameras don’t match this calibration\..*Ground plane Not set/);
});

test('a lost server is named in every phase, for as long as it is away', () => {
    recordingState();
    assert.doesNotMatch(text(<CalibrationTitleBar/>), /Server/);
    store.dispatch(wsConnectionChanged(false));
    assert.match(text(<CalibrationTitleBar/>), /^Calibration mode walk_calibration Server not connected$/);
    store.dispatch(serverDisconnected());
    assert.match(text(<CalibrationTitleBar/>), /^Calibration mode Server not connected Close$/);
    store.dispatch(wsConnectionChanged(true));
    assert.match(text(<CalibrationTitleBar/>), /^Calibration mode Close$/);
});

test('ready: a camera is not said to miss the board before live tracking has looked for it', async () => {
    const marks = () => markup().match(/aria-label="(Starting|Sees the board|Does not see the board)"|<td>–<\/td>/g);
    const overlay = (cameraId: string, corners: number) => ({cameraId, layer: OverlayLayer.DETECTIONS, frameNumber: 1, columns: ['x'],
        names: Array.from({length: 8}, (_, i) => `CharucoCorner-${i}`),
        data: Float32Array.from({length: 8}, (_, i) => i < corners ? i : NaN)}) as unknown as OverlayFrame;
    store.dispatch(applyRealtimePipeline.pending('apply', defaultRealtimePipelineConfig));
    assert.deepEqual(marks(), Array(3).fill('aria-label="Starting"'));
    boardCheck.addOverlay(overlay('a', 8));
    boardCheck.addOverlay(overlay('b', 0));
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(marks(), ['aria-label="Sees the board"', 'aria-label="Does not see the board"', '<td>–</td>'],
        'a camera that live tracking leaves out is not starting for ever');
    boardCheck.clear();
    store.dispatch(applyRealtimePipeline.rejected(new Error('no GPU'), 'apply', defaultRealtimePipelineConfig));
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.deepEqual(marks(), Array(3).fill('<td>–</td>'));
});

test('ready: cameras that are still being connected are listed as starting', () => {
    const camera = (id: string, index: number, selected = true): Camera => {
        const config = createDefaultCameraConfig(id, index, 'Camera');
        return {id, index, name: 'Camera', actualConfig: config, desiredConfig: config, hasConfigMismatch: false,
            connectionStatus: 'available', selected, realtimeEnabled: true, deviceInfo: {}};
    };
    store.dispatch(detectCameras.fulfilled([camera('b', 2), camera('unused', 0, false), camera('a', 1)], 'detect', undefined));
    const shown = () => html(<CalibrationSidebar/>, {...context, connectedCameraIds: []}).match(/Camera \d|Starting/g);
    assert.equal(shown(), null);
    store.dispatch(applyRealtimePipeline.pending('apply', defaultRealtimePipelineConfig));
    assert.deepEqual(shown(), ['Camera 1', 'Starting', 'Camera 2', 'Starting']);
    store.dispatch(applyRealtimePipeline.rejected(new Error('unplugged'), 'apply', defaultRealtimePipelineConfig));
    assert.equal(shown(), null);
    store.dispatch(detectCameras.fulfilled([], 'detect', undefined));
});

test('recording without live tracking says that nothing is known, and counts as soon as it joins in', () => {
    calibrationCapture.clear();
    recordingState();
    assert.match(text(<CalibrationSidebar/>), /Calibrate Ground plane Not set Set Ground Plane Cameras .*Camera 0 – – – – Camera 1 .* 0 1 2 0 – – 1 – – 2 – –$/);
    store.dispatch(applyRealtimePipeline.pending('apply', defaultRealtimePipelineConfig));
    assert.equal(markup().match(/aria-label="Starting"/g)?.length, 3);
});

test('recording: the counts and errors of every camera and every pair', async () => {
    recordingState();
    const capture = {
        board: {squares_x: 7, squares_y: 5, square_length_mm: 58, seen: true},
        cameras: [['a', 135, 2.04], ['b', 84, undefined], ['c', 181, 1.8]].map(([id, shared_views, median_error_px]) => ({
            id, shared_views, median_error_px, p90_error_px: undefined, sees_board: id === 'a', placed: true,
            trace: {cell_px: 4, columns: 1, rows: 1, bits: new Uint8Array(1)}, position_estimates: new Uint8Array()})),
        pairs: [{camera_ids: ['a', 'b'], shared_views: 38}, {camera_ids: ['a', 'c'], shared_views: 135}, {camera_ids: ['b', 'c'], shared_views: 84}],
        ground_plane: {still_frames: 4, longest_still_frames: 6, needed_frames: 10, applied: false, set_by_user: false},
    } as CalibrationCapture;
    calibrationCapture.receive(capture);
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.match(text(<CalibrationTitleBar/>), /^Calibration mode walk_calibration$/, 'nothing but the red button ends a recording');
    const shown = text(<CalibrationSidebar/>);
    assert.match(shown, /^Recording 00:07 Stop Recording & Calibrate Ground plane Not set Set Ground Plane Board stationary 4 \/ 10 frames/);
    assert.match(shown, /Camera 0 135 2\.0 – Camera 1 84 – – Camera 2 181 1\.8 –/);
    assert.match(shown, /Shared views per camera pair of 200 0 1 2 0 38 135 1 38 84 2 135 84 Charuco board Squares 7 × 5 Square length 58 mm$/,
        'every camera on both sides');
    assert.equal(markup().match(/Sees the board/g)?.length, 1);
    calibrationCapture.receive({...capture, ground_plane: {...capture.ground_plane!, set_by_user: true}});
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.match(text(<CalibrationSidebar/>), /Calibrate Ground plane Set Set Ground Plane Cameras/, 'the board no longer has to lie still');
});

test('the button says the same while the server works on it, and stays usable after it failed', () => {
    recordingState();
    const button = () => /<button[^>]*is-recording[^>]*>([^<]*)</.exec(markup())!;
    store.dispatch(stopCalibrationRecording.pending('stop', undefined));
    assert.match(button()[0], /aria-busy="true"/);
    assert.equal(button()[1], 'Stop Recording &amp; Calibrate');
    store.dispatch(stopCalibrationRecording.rejected(new Error('busy'), 'stop', undefined, 'busy'));
    assert.match(button()[0], /aria-busy="false"/);
    assert.doesNotMatch(button()[0], /disabled/);
    store.dispatch(startCalibrationRecording.rejected(new Error('no cameras'), 'start', undefined, 'no cameras'));
    idleState();
    assert.match(markup(), /aria-busy="false">Record Calibration</);
});

/** A job as the server tells about it, with its three steps. */
const job = (status: 'running' | 'complete', ...steps: Array<Partial<TaskOperation>>) => store.dispatch(taskSnapshotReceived({
    server_instance_id: '00000000-0000-4000-8000-000000000007', revision: ++revision, recording_owners: [], tasks: [{
        task_id: 'job', revision, task_type: 'calibration', status, timing: null, cameras: [],
        recording: {base_directory: 'C:\\recordings', recording_name: 'walk_calibration', full_path: PATH},
        progress: {phase: status === 'running' ? 'collecting_camera_output' : 'complete', progress_fraction: null, detail: ''},
        created_at: new Date(Date.now() - 83_000).toISOString(), updated_at: new Date().toISOString(),
        operations: ['Detect points in camera videos', 'Calibrate cameras', 'Save results'].map((label, i) => ({
            operation_id: ['detect_points', 'calibrate_cameras', 'save_results'][i], label, status: 'waiting' as const, progress_fraction: null, detail: '',
            completed: null, total: null, unit: null, items: [], measure: null, elapsed_seconds: null, seconds_per_motion_frame: null, ...steps[i]}))}]}));
let revision = 0;

test('calibrating: how long already, that it goes on without the view, and how to end it', () => {
    recordingState();
    idleState();
    const before = text(<CalibrationSidebar/>);
    assert.match(before, /^Calibrating 00:00 Close Cancel Calibration You can close this view\. The calibration keeps running in the background\. Detect points in camera videos Starting Camera 0 – Camera 1 – Camera 2 – Calibrate cameras Save results/,
        'also before the server has told about the job');
    job('running');
    assert.match(text(<CalibrationSidebar/>), /^Calibrating 01:2[34] Close Cancel Calibration/);
    assert.match(text(<CalibrationTitleBar/>), /^Calibration mode walk_calibration Close$/, 'the corner that closes the view never ends the calibration');
});

test('calibrating: the frames of each camera, then the error on its way down', () => {
    recordingState();
    idleState();
    const items = [['c', 40], ['a', 92], ['b', 92]].map(([label, completed]) => ({label: String(label), completed: Number(completed), total: 100, unit: 'frames'}));
    job('running', {status: 'running', completed: 224, total: 300, unit: 'frames', progress_fraction: 224 / 300, items});
    assert.match(text(<CalibrationSidebar/>), /camera videos 74% Camera 0 92 \/ 100 Camera 1 92 \/ 100 Camera 2 40 \/ 100 Calibrate cameras Save results/);
    const done = {status: 'complete' as const, completed: 300, total: 300, unit: 'frames', progress_fraction: 1, items};
    job('running', done, {status: 'running', measure: {label: 'Reprojection error', unit: 'px', values: [7.54, 1.2, .58]}});
    assert.match(text(<CalibrationSidebar/>), /camera videos 300 frames Calibrate cameras Reprojection error 0\.58 px 7\.54 px Save results/, 'only the step at work is open');
    assert.match(markup(), /<svg[^>]*aria-label="From 7\.54 to 0\.58 px"/);
    job('running', done, {status: 'complete', measure: {label: 'Reprojection error', unit: 'px', values: [7.54, .58]}}, {status: 'running'});
    assert.match(text(<CalibrationSidebar/>), /Calibrate cameras 0\.58 px Save results/);
});

test('calibrated: the numbers of this recording, never those of the calibration before', () => {
    store.dispatch(calibrationLoadedFromBundle(calibration('C:\\recordings\\earlier\\earlier.toml', [9, 9, 9])));
    recordingState();
    idleState();
    job('complete');
    assert.match(text(<CalibrationSidebar/>), /^Record Again Done$/);
    store.dispatch(calibrationLoadedFromBundle(calibration(`${PATH}\\walk_calibration.toml`, [.31, .36, .3])));
    const shown = text(<CalibrationSidebar/>);
    assert.match(shown, /^Record Again Done Ground plane Not set Set Ground Plane Reference frame offset None Edit… Cameras/);
    assert.match(shown, /Camera 0 100 0\.3 0\.9 Camera 1 101 0\.4 1\.1 Camera 2 102 0\.3 0\.9/);
    assert.match(shown, /0 45 142 1 45 152 2 142 152/);
    assert.match(text(<CalibrationTitleBar/>), /^Calibration mode walk_calibration$/);
});
