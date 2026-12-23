import assert from 'node:assert/strict';
import {store} from '../../index';
import {camerasConnectOrUpdate, closeCameras, pauseUnpauseCameras} from './cameras-thunks';
import {cameraDesiredConfigUpdated} from './cameras-slice';
import {CameraConfig, createDefaultCameraConfig} from './cameras-types';
import {stopRecording} from '../recording/recording-thunks';
import {serverStateReceived} from '../connection/connection-slice';

async function checkControls() {
    const original = globalThis.fetch;
    const calls: string[] = [];
    try {
        globalThis.fetch = async (input, init) => {
            const path = new URL(String(input)).pathname;
            calls.push(`${init?.method} ${path}`);
            if (path.endsWith('/pause')) {
                const {paused} = JSON.parse(String(init?.body));
                assert.equal(typeof paused, 'boolean');
                // The pushed state can arrive before the HTTP response.
                store.dispatch(serverStateReceived({server_pid: 1, state: {camera_groups: {
                    group: {id: 'group', backend: 'python', configs: {}, cameras: {}, alive: true,
                        recording_in_progress: false, paused},
                }, realtime_pipelines: []}}));
                return new Response(JSON.stringify({paused}));
            }
            return new Response('[]');
        };
        await store.dispatch(pauseUnpauseCameras()).unwrap();
        assert.equal(store.getState().cameras.isPaused, true);
        await store.dispatch(pauseUnpauseCameras()).unwrap();
        assert.equal(store.getState().cameras.isPaused, false);
        assert.equal(await store.dispatch(stopRecording()).unwrap(), null);
        assert.deepEqual(calls, ['PUT /skellycam/camera/group/all/pause',
            'PUT /skellycam/camera/group/all/pause', 'POST /skellycam/camera/group/all/record/stop']);
        console.log('Camera control requests and pushed-state race passed');
    } finally {
        globalThis.fetch = original;
    }
}

type Sent = {configs: Record<string, CameraConfig>; signal?: AbortSignal | null; answer: (changes?: Partial<CameraConfig>) => void};

async function checkSettingsRequests() {
    const storage = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
    }});
    const originalFetch = globalThis.fetch;
    const originalSetTimeout = globalThis.setTimeout;
    const sent: Sent[] = [];
    const settle = () => new Promise(resolve => originalSetTimeout(resolve, 5));
    const camera = () => store.getState().cameras.cameras.find(item => item.id === 'cam')!;
    const edit = (config: Partial<CameraConfig>) =>
        store.dispatch(cameraDesiredConfigUpdated({cameraId: 'cam', config}));
    try {
        globalThis.fetch = (input, init) => {
            if (!new URL(String(input)).pathname.endsWith('/group/apply')) return Promise.resolve(new Response('null'));
            const configs = JSON.parse(String(init?.body)).camera_configs as Record<string, CameraConfig>;
            return new Promise((resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
                sent.push({configs, signal: init?.signal, answer: (changes = {}) => resolve(new Response(JSON.stringify({
                    camera_configs: {cam: {...configs.cam, exposure_mode: 'MANUAL', ...changes}}})))});
            });
        };
        store.dispatch(serverStateReceived({server_pid: 1, state: {camera_groups: {
            group: {id: 'group', backend: 'python', configs: {cam: {...createDefaultCameraConfig('cam', 0, 'Camera'),
                exposure_mode: 'MANUAL', exposure: -7}}, cameras: {}, alive: true, recording_in_progress: false, paused: false},
        }, realtime_pipelines: []}}));
        if (store.getState().cameras.autoApply) store.dispatch({type: 'cameras/autoApplyToggled'});

        edit({exposure_mode: 'RECOMMEND'});
        const recommending = store.dispatch(camerasConnectOrUpdate());
        await settle();
        edit({rotation: 2});
        const rotating = store.dispatch(camerasConnectOrUpdate());
        await settle();
        assert.equal(sent.length, 1, 'the second request waits for the recommendation');
        sent[0].answer({exposure: -9});
        await recommending.unwrap();
        await settle();
        assert.equal(sent[1].configs.cam.exposure, -9, 'the recommended exposure is kept');
        assert.equal(sent[1].configs.cam.rotation, 2, 'the change made meanwhile is kept');
        sent[1].answer();
        await rotating.unwrap();
        assert.equal(camera().hasConfigMismatch, false);

        const running = store.dispatch(camerasConnectOrUpdate());
        await settle();
        const waiting = store.dispatch(camerasConnectOrUpdate());
        await store.dispatch(closeCameras()).unwrap();
        sent[2].answer();
        await running;
        await waiting;
        assert.equal(sent.length, 3, 'a waiting request does not reopen closed cameras');
        assert.equal(store.getState().cameras.error, null);

        globalThis.setTimeout = ((run: () => void, delay?: number) =>
            originalSetTimeout(run, (delay ?? 0) >= 1000 ? 1 : delay)) as typeof setTimeout;
        await store.dispatch(camerasConnectOrUpdate());
        assert.match(store.getState().cameras.error ?? '', /did not finish applying these settings within 15 seconds/);
        console.log('Camera settings requests passed');
    } finally {
        globalThis.fetch = originalFetch;
        globalThis.setTimeout = originalSetTimeout;
    }
}
void checkControls().then(checkSettingsRequests).catch(error => {console.error(error); process.exitCode = 1;});
