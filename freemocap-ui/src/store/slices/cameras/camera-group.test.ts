import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';
import {store} from '@/store';
import {startCalibrationRecording, stopCalibrationRecording} from '@/store/slices/calibration/calibration-thunks';
import {serverDisconnected, serverStateReceived, wsConnectionChanged} from '@/store/slices/connection/connection-slice';
import {applyRealtimePipeline, closePipeline, connectChosenCameras, updateCameraGroup} from '@/store/slices/realtime';
import {defaultRealtimePipelineConfig} from '@/store/slices/realtime/realtime-types';
import {pendingOperationSet, startRecording, stopRecording} from '@/store/slices/recording';
import {selectCameraGroup} from './camera-group';
import {autoApplyToggled, cameraDesiredConfigUpdated, cameraRealtimeToggled, cameraSelectionToggled, configCopiedToAll, savedSettingsCleared} from './cameras-slice';
import {applyCameraSettings, camerasConnectOrUpdate, closeCameras, detectCameras, recommendExposure} from './cameras-thunks';
import {type Camera, type CameraConfig, type CaptureMode, createDefaultCameraConfig} from './cameras-types';
import {commonFramerates} from './capture-modes';

const stored = new Map<string, string>();
Object.assign(globalThis, {localStorage: {getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key)}});

const sizes = (framerates: number[], ...all: [number, number][]): CaptureMode[] => all.map(([width, height]) => ({width, height, framerates}));
const WEBCAM = sizes([15, 30], [1920, 1080], [1280, 720], [640, 480]);
/** Camera 2 has only 4K at 29 fps, as a capture card reports it. */
const MODES: Record<string, CaptureMode[]> = {a: WEBCAM, b: WEBCAM, c: sizes([29], [3840, 2160]), d: WEBCAM};
const camera = (id: string, index: number): Camera => {
    const size = MODES[id][id === 'c' ? 0 : 1];
    const config = {...createDefaultCameraConfig(id, index, 'USB Camera'), resolution: {width: size.width, height: size.height}, framerate: id === 'c' ? 29 : 30, exposure: -6};
    return {id, index, name: 'USB Camera', actualConfig: config, desiredConfig: config, hasConfigMismatch: false, connectionStatus: 'available',
        selected: id === 'a' || id === 'b', realtimeEnabled: true, deviceInfo: {supportedModes: MODES[id]}};
};

/** A server that does what SkellyCam does with a group, and answers at once or when a function in `answers` is called. */
let running: Record<string, CameraConfig> | null, sent: {path: string; body: any}[], answers: (() => void)[], waits: boolean, reportsAtOnce: boolean, refusal: string | null, isProcessing: boolean, isRecording: boolean, groups: number, closings: number, closingTakesMs: number, startingTakesMs: number;
const report = () => store.dispatch(serverStateReceived({server_pid: 1, state: {
    camera_groups: running ? {['group' + groups]: {id: 'group' + groups, backend: 'python', configs: running, cameras: {}, alive: true, recording_in_progress: isRecording, paused: false}} : {},
    realtime_pipelines: isProcessing ? [{id: 'live', camera_group_id: 'group' + groups, camera_ids: Object.keys(running ?? {}), alive: true}] : [],
}}));
const sizeOf = ({resolution}: CameraConfig) => `${resolution.width}x${resolution.height}`;
const shapeOf = (configs: Record<string, CameraConfig>) => Object.keys(configs).sort().map(id => id + sizeOf(configs[id])).join();
globalThis.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname, body = init?.body ? JSON.parse(String(init.body)) : null;
    sent.push({path, body});
    if (path.endsWith('/realtime/apply')) {
        await new Promise(resolve => setTimeout(resolve, startingTakesMs));
        isProcessing = true; report();
        return new Response(JSON.stringify({pipeline_id: 'live', camera_group_id: 'group' + groups, resolved_config: body.realtimeConfig}));
    }
    if (path.endsWith('/close/all')) { await new Promise(resolve => closingTakesMs < Infinity && setTimeout(resolve, closingTakesMs)); running = null; closings++; report(); return new Response('true'); }
    if (path.includes('/record/')) { isRecording = path.endsWith('/start'); report(); return new Response('[]'); }
    if (!path.endsWith('/group/apply')) return new Response('null');
    if (refusal) return new Response(JSON.stringify({detail: refusal}), {status: 422});
    const configs = body.camera_configs as Record<string, CameraConfig>;
    if (!running || shapeOf(configs) !== shapeOf(running)) { running = null; isProcessing = false; report(); groups++; }
    const closingsBefore = closings;
    if (waits) await new Promise<void>((resolve, reject) => { answers.push(resolve); init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)); });
    const answer = Object.fromEntries(Object.entries(configs).map(([id, config]): [string, CameraConfig] =>
        [id, config.exposure_mode === 'RECOMMEND' ? {...config, exposure_mode: 'MANUAL', exposure: -9} : config]));
    if (closings === closingsBefore) { running = answer; if (reportsAtOnce) report(); }
    return new Response(JSON.stringify({group_id: 'group' + groups, camera_configs: answer}));
};
const applies = () => sent.filter(({path}) => path.endsWith('/group/apply')).map(({body}) => body.camera_configs as Record<string, CameraConfig>);
/** What the server was asked to do, in this order. */
const asked = () => sent.map(({path}) => path.split('/').slice(-2).join('/')).filter(path => /apply$|start$/.test(path));
const startRealtime = () => store.dispatch(applyRealtimePipeline(defaultRealtimePipelineConfig));
const record = () => store.dispatch(startRecording({recordingName: 'trial-1', recordingDirectory: '/recordings/trial-1'}));
const group = () => selectCameraGroup(store.getState());
const desired = (id: string) => store.getState().cameras.cameras.find(item => item.id === id)!.desiredConfig;
const edit = (id: string, config: Partial<CameraConfig>) => store.dispatch(cameraDesiredConfigUpdated({cameraId: id, config}));
const ids = (cameras: Camera[]) => cameras.map(({id}) => id).join('');
/** Longer than changes are collected for. */
const settle = () => new Promise(resolve => setTimeout(resolve, 450));
const soon = () => new Promise(resolve => setTimeout(resolve, 20));

beforeEach(async () => {
    running = null; sent = []; answers = []; waits = false; reportsAtOnce = true; refusal = null; isProcessing = false; isRecording = false; groups = 0; closings = 0; closingTakesMs = 0; startingTakesMs = 0;
    store.dispatch(serverDisconnected()); store.dispatch(wsConnectionChanged(true));
    if (!store.getState().cameras.autoApply) store.dispatch(autoApplyToggled());
    store.dispatch(detectCameras.fulfilled([], 'none', undefined));
    store.dispatch(detectCameras.fulfilled([camera('a', 0), camera('b', 1), camera('c', 2), camera('d', 3)], 'found', undefined));
    await store.dispatch(camerasConnectOrUpdate()).unwrap();
    sent = [];
});

test('an exposure goes to the cameras that run, and restarts nothing that waits', async () => {
    edit('b', {resolution: {width: 1920, height: 1080}});
    store.dispatch(cameraSelectionToggled('d')); store.dispatch(cameraSelectionToggled('a'));
    edit('a', {exposure: -8});
    await settle();
    assert.equal(applies().length, 1);
    const [{a, b, ...others}] = applies();
    assert.deepEqual([a.exposure, a.use_this_camera, sizeOf(b), Object.keys(others)], [-8, true, '1280x720', []]);
    assert.equal(groups, 1, 'the group is still the same one');
    assert.deepEqual([ids(group().added), ids(group().removed), ids(group().resized)], ['d', 'a', 'b'], 'and the rest goes on waiting');
});

test('a new resolution alone sends nothing', async () => {
    edit('b', {resolution: {width: 640, height: 480}});
    await settle();
    assert.deepEqual([applies().length, sizeOf(desired('b'))], [0, '640x480']);
});

test('Update group sends all of it, and a camera that joins takes the frame rate of the group', async () => {
    edit('a', {framerate: 15}); edit('b', {framerate: 15}); await settle();
    edit('b', {resolution: {width: 1920, height: 1080}});
    store.dispatch(cameraSelectionToggled('d'));
    await store.dispatch(updateCameraGroup());
    const {a, b, d} = applies().at(-1)!;
    assert.deepEqual([sizeOf(a), sizeOf(b), sizeOf(d), d.framerate], ['1280x720', '1920x1080', '1280x720', 15]);
    assert.deepEqual([ids(group().members), group().needsRestart, group().isRestarting], ['abd', false, false]);
});

test('the group stays in view while its cameras restart', async () => {
    store.dispatch(cameraSelectionToggled('d'));
    waits = true;
    const update = store.dispatch(updateCameraGroup()); await soon();
    assert.equal(store.getState().connection.cameraGroups.length, 0, 'the server reports none meanwhile');
    assert.deepEqual([ids(group().members), group().isRestarting, group().isLocked], ['ab', true, true]);
    answers[0](); await update;
    assert.deepEqual([ids(group().members), group().isRestarting, group().isLocked], ['abd', false, false]);
});

test('what is changed while a request is under way survives its answer and is sent next', async () => {
    waits = true;
    edit('a', {exposure: -8}); await settle();
    edit('a', {exposure: -10});
    answers[0](); await soon();
    assert.equal(desired('a').exposure, -10);
    waits = false; await settle();
    assert.deepEqual([applies().at(-1)!.a.exposure, desired('a').exposure, running!.a.exposure], [-10, -10, -10]);
});

test('a state that the server reported before it took a change does not turn the control back', async () => {
    waits = true;
    edit('a', {exposure: -8}); await settle();
    report();
    assert.equal(desired('a').exposure, -8);
    answers[0](); await soon();
    assert.equal(desired('a').exposure, -8);
});

test('the answer counts at once, though the server reports its state only once a second', async () => {
    reportsAtOnce = false;
    edit('a', {exposure: -8}); await settle();
    edit('b', {exposure: -9}); await settle();
    assert.deepEqual([applies().at(-1)!.a.exposure, desired('a').exposure], [-8, -8], 'the second request does not undo the first');
    store.dispatch(cameraSelectionToggled('d')); store.dispatch(cameraSelectionToggled('a'));
    await store.dispatch(updateCameraGroup());
    assert.deepEqual([ids(group().members), store.getState().cameras.groupId], ['bd', 'group2'], 'the new group does not vanish until then');
    report();
    assert.deepEqual([ids(group().members), store.getState().cameras.groupId], ['bd', 'group2']);
});

test('requests go one after the other', async () => {
    waits = true;
    edit('a', {exposure: -8}); await settle();
    edit('b', {exposure: -9}); await settle();
    assert.equal(applies().length, 1);
    answers[0](); await soon();
    assert.deepEqual([applies().length, applies()[1].a.exposure, applies()[1].b.exposure], [2, -8, -9]);
    answers[1](); await soon();
});

test('a refused exposure shows again what the camera runs, and the next one goes out as usual', async () => {
    refusal = 'no'; edit('a', {exposure: -8}); await settle();
    assert.deepEqual([desired('a').exposure, store.getState().cameras.error], [-6, 'no']);
    refusal = null; edit('a', {exposure: -7}); await settle();
    assert.deepEqual([running!.a.exposure, store.getState().cameras.error], [-7, null]);
});

test('a server that does not answer is given up on, and the next change goes out as usual', async () => {
    const {setTimeout: original} = globalThis;
    globalThis.setTimeout = ((run: () => void, ms = 0) => original(run, ms >= 10_000 ? 1 : ms)) as typeof setTimeout;
    waits = true;
    try { edit('a', {exposure: -8}); await settle(); } finally { globalThis.setTimeout = original; }
    assert.deepEqual([desired('a').exposure, store.getState().cameras.error], [-6, 'The server did not answer within 15 s']);
    waits = false; edit('a', {exposure: -7}); await settle();
    assert.deepEqual([running!.a.exposure, store.getState().cameras.error], [-7, null]);
});

test('a refused update of the group goes on waiting', async () => {
    edit('b', {resolution: {width: 1920, height: 1080}}); store.dispatch(cameraSelectionToggled('d'));
    refusal = 'no'; await store.dispatch(updateCameraGroup());
    assert.deepEqual([ids(group().added), ids(group().resized), group().isRestarting, sizeOf(desired('b'))], ['d', 'b', false, '1920x1080']);
});

test('real-time processing comes back after a restart, and only then', async () => {
    await store.dispatch(updateCameraGroup());
    assert.deepEqual(asked(), ['group/apply'], 'it did not run');
    await startRealtime(); sent = [];
    await store.dispatch(updateCameraGroup());
    assert.deepEqual(asked(), ['group/apply'], 'nothing restarted');
    store.dispatch(cameraSelectionToggled('d')); sent = [];
    await store.dispatch(updateCameraGroup());
    assert.deepEqual(asked(), ['group/apply', 'realtime/apply']);
    assert.deepEqual(sent.at(-1)!.body.realtimeCameraIds.sort(), ['a', 'b', 'd']);
});

test('real-time processing that is still starting comes back after a restart too', async () => {
    startingTakesMs = 60;
    const start = startRealtime(); await soon();
    store.dispatch(cameraSelectionToggled('d'));
    await store.dispatch(updateCameraGroup()); await start;
    assert.deepEqual(asked(), ['realtime/apply', 'group/apply', 'realtime/apply']);
});

test('real-time processing waits for what the cameras are doing, or the server would set them back to the middle of it', async () => {
    waits = true;
    const recommending = store.dispatch(recommendExposure(['a', 'b'])); await soon();
    const start = startRealtime(); await soon();
    assert.deepEqual([asked(), store.getState().realtime.applyPending], [['group/apply'], true]);
    answers[0](); await recommending; await start;
    assert.deepEqual([asked(), store.getState().realtime.isConnected], [['group/apply', 'realtime/apply'], true]);
});

test('a start that still waits is given up when it is switched off, or the cameras are closed', async () => {
    waits = true;
    for (const end of [closePipeline, closeCameras]) {
        void store.dispatch(recommendExposure(['a'])); await soon();
        const start = startRealtime(); await soon();
        const ending = store.dispatch(end()); answers.at(-1)!(); await ending; await start; await soon();
        const {applyPending, isConnected, error} = store.getState().realtime;
        assert.deepEqual([asked().includes('realtime/apply'), applyPending, isConnected, error], [false, false, false, null], end.typePrefix);
    }
});

test('with no camera chosen for it, real-time processing says so and does not take all of them', async () => {
    store.dispatch(cameraRealtimeToggled('a')); store.dispatch(cameraRealtimeToggled('b'));
    await startRealtime();
    assert.deepEqual([asked(), store.getState().realtime.error], [[], 'No camera is chosen for it. Click the lightning bolt of at least one.']);
    store.dispatch(cameraRealtimeToggled('b'));
    await startRealtime();
    assert.deepEqual(sent.at(-1)!.body.realtimeCameraIds, ['b']);
});

test('a turn right before a recording is in the images before it starts, and not in the middle of it', async () => {
    edit('a', {rotation: 0});
    await record(); await settle();
    assert.deepEqual([asked(), applies()[0]?.a.rotation], [['group/apply', 'record/start'], 0]);
});

test('from the click on Start until the recording ends nothing can be set, and nothing is sent, whoever asks', async () => {
    store.dispatch(pendingOperationSet({type: 'start', timestamp: 0}));
    assert.deepEqual([group().isLocked, group().isRecording], [true, true]);
    store.dispatch(autoApplyToggled()); edit('a', {rotation: 0});
    await record();
    store.dispatch(autoApplyToggled()); await settle();
    await store.dispatch(updateCameraGroup());
    assert.deepEqual([asked(), store.getState().cameras.error], [['record/start'], 'Stop the recording first']);
    await store.dispatch(stopRecording()); await settle();
    assert.equal(running!.a.rotation, 0, 'what waited goes out afterwards');
});

test('what was changed during a calibration recording goes out when it ends too', async () => {
    store.dispatch(startCalibrationRecording.fulfilled({success: true}, 'start', undefined));
    edit('a', {rotation: 0}); await settle();
    assert.deepEqual([group().isLocked, applies().length], [true, 0]);
    store.dispatch(stopCalibrationRecording.fulfilled({success: true}, 'stop', undefined)); await settle();
    assert.equal(running!.a.rotation, 0);
});

test('real-time processing takes the group as it runs', async () => {
    edit('b', {resolution: {width: 1920, height: 1080}}); store.dispatch(cameraSelectionToggled('d'));
    await store.dispatch(applyRealtimePipeline(defaultRealtimePipelineConfig));
    const {cameraConfigs, realtimeCameraIds} = sent.at(-1)!.body;
    assert.deepEqual([cameraConfigs, realtimeCameraIds], [null, ['a', 'b']]);
    await store.dispatch(closeCameras()); isProcessing = false; report();
    await store.dispatch(connectChosenCameras());
    assert.equal(groups, 2);
});

test('"Connect / Apply Settings" in the menu connects as the buttons do when there is no group yet', async () => {
    await store.dispatch(closeCameras()); isProcessing = false; report();
    sent = [];
    await store.dispatch(updateCameraGroup());
    assert.deepEqual(sent.map(({path}) => path.split('/').slice(-2).join('/')).filter(path => path.endsWith('/apply')), ['group/apply', 'realtime/apply']);
});

test('Recommend is for the cameras it was clicked for, at once and without Auto-apply', async () => {
    store.dispatch(autoApplyToggled());
    waits = true;
    const request = store.dispatch(recommendExposure(['b'])); await soon();
    assert.deepEqual([group().recommending, group().isLocked], [['b'], true]);
    assert.deepEqual([applies()[0].a.exposure_mode, applies()[0].b.exposure_mode], ['MANUAL', 'RECOMMEND']);
    answers[0](); await request;
    assert.deepEqual([group().recommending, desired('a').exposure, desired('b').exposure, desired('b').exposure_mode], [[], -6, -9, 'MANUAL']);
});

test('without Auto-apply changes wait, and Apply sends them without a restart', async () => {
    store.dispatch(autoApplyToggled());
    edit('a', {exposure: -8}); await settle();
    assert.deepEqual([applies().length, group().isUnsent, group().needsRestart], [0, true, false]);
    await store.dispatch(applyCameraSettings());
    assert.deepEqual([running!.a.exposure, group().isUnsent], [-8, false]);
});

test('what waited goes out when Auto-apply is switched on again', async () => {
    store.dispatch(autoApplyToggled());
    edit('a', {exposure: -8}); await settle();
    store.dispatch(autoApplyToggled()); await settle();
    assert.deepEqual([applies().length, running!.a.exposure], [1, -8]);
});

test('copying gives each camera only what it has, and never the frame rate', async () => {
    edit('a', {rotation: 0, exposure: -9, resolution: {width: 1920, height: 1080}});
    store.dispatch(configCopiedToAll('a'));
    assert.deepEqual(['b', 'c', 'd'].map(id => [desired(id).rotation, desired(id).exposure, sizeOf(desired(id)), desired(id).framerate]),
        [[0, -9, '1920x1080', 30], [0, -9, '3840x2160', 29], [0, -9, '1920x1080', 30]]);
    await settle();
    assert.deepEqual([running!.b.exposure, sizeOf(running!.b), ids(group().resized)], [-9, '1280x720', 'ab']);
});

test('reset leaves the group together and sets each camera to what it has', async () => {
    edit('a', {rotation: 0, exposure: -9}); edit('d', {resolution: {width: 640, height: 480}}); await settle();
    store.dispatch(savedSettingsCleared()); await settle();
    assert.deepEqual(['a', 'b', 'c', 'd'].map(id => [desired(id).rotation, desired(id).exposure, sizeOf(desired(id)), desired(id).framerate]),
        [[-1, -7, '1280x720', 30], [-1, -7, '1280x720', 30], [-1, -7, '3840x2160', 29], [-1, -7, '1280x720', 30]]);
    assert.deepEqual([running!.a.exposure, ids(group().members), ids(group().added)], [-7, 'ab', '']);
});

test('reset is remembered, and so is which cameras are checked', () => {
    store.dispatch(cameraSelectionToggled('b')); edit('a', {exposure: -9});
    store.dispatch(savedSettingsCleared());
    const {a, b} = JSON.parse([...stored.values()].find(value => value.includes('"desiredConfig"')) ?? '{}');
    assert.deepEqual([a?.desiredConfig.exposure, a?.selected, b?.selected], [-7, true, false]);
});

test('a checked camera without the frame rate of the group is named, before the server loses the group over it', () => {
    store.dispatch(cameraSelectionToggled('c'));
    assert.deepEqual([ids(group().added), ids(group().misfits)], ['c', 'c']);
});

test('nor does the menu send an update that would lose the group', async () => {
    store.dispatch(cameraSelectionToggled('c'));
    await store.dispatch(updateCameraGroup());
    assert.deepEqual([asked(), store.getState().cameras.error], [[], 'Camera 2 does not have the frame rate of the group at its resolution.']);
});

test('only frame rates that every camera of the group has are offered, now and at a resolution that waits', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(id => store.getState().cameras.cameras.find(item => item.id === id)!);
    assert.deepEqual([commonFramerates([a, b]), commonFramerates([a, c])], [[15, 30], []]);
    const noisy = {...b, deviceInfo: {supportedModes: sizes([15, 30.00003], [1280, 720])}};
    assert.deepEqual(commonFramerates([a, noisy]), [15, 30], 'the same rate is listed once');
    const only = {...b, deviceInfo: {supportedModes: [...sizes([15, 30], [1280, 720]), ...sizes([15], [1920, 1080])]}};
    assert.deepEqual(commonFramerates([a, only]), [15, 30]);
    assert.deepEqual(commonFramerates([a, {...only, desiredConfig: {...only.desiredConfig, resolution: {width: 1920, height: 1080}}}]), [15]);
});

test('a server that is gone takes everything with it that was under way', async () => {
    waits = true;
    edit('a', {exposure: -8}); await settle();
    void store.dispatch(recommendExposure(['a'])); void store.dispatch(updateCameraGroup());
    store.dispatch(serverDisconnected()); await soon();
    const {groupId, unsentEdits, sentEdits, restarting, recommending, isConnecting, isLoading, error} = store.getState().cameras;
    assert.deepEqual([groupId, unsentEdits, sentEdits, restarting, recommending, isConnecting, isLoading, error], [null, {}, {}, [], [], false, false, null]);
    assert.equal(applies().length, 1, 'what still waited is not sent to the next server');
});

test('a server that comes back does not wait for requests to the one before', async () => {
    waits = true;
    edit('a', {exposure: -8}); await settle();
    store.dispatch(serverDisconnected());
    running = null; waits = false;
    store.dispatch(wsConnectionChanged(true));
    await store.dispatch(camerasConnectOrUpdate()).unwrap();
    assert.deepEqual([ids(group().members), store.getState().cameras.error], ['ab', null]);
});

test('closing waits for nothing, and no late answer brings the group back', async () => {
    waits = true;
    edit('a', {exposure: -8}); await settle();
    const closing = store.dispatch(closeCameras());
    assert.equal(group().isLocked, true);
    await closing; answers[0](); await soon();
    assert.deepEqual([ids(group().members), store.getState().cameras.groupId, group().isLocked, store.getState().cameras.error], ['', null, false, null]);
});

test('once the group is gone nothing is locked, also when the server never answers the request that closed it', () => {
    closingTakesMs = Infinity;
    void store.dispatch(closeCameras());
    assert.equal(group().isLocked, true);
    running = null; report();
    assert.equal(group().isLocked, false);
});

test('a change right before closing does not open the cameras again', async () => {
    closingTakesMs = 600;
    edit('a', {exposure: -8});
    const closing = store.dispatch(closeCameras()); edit('a', {exposure: -9});
    await settle(); await closing;
    assert.deepEqual([applies().length, groups, ids(group().members)], [0, 1, '']);
});
