import {serverClient} from '@/services/server/sdk';
// cameras-thunks.ts
import {createAction, createAsyncThunk, type Dispatch} from '@reduxjs/toolkit';
import type {AppThunk, RootState} from '../../root-state-types';
import {serverUrls} from '@/services';
import {selectCameraGroup, selectUnsentLiveEdits} from './camera-group';
import {
    Camera,
    CameraConfig,
    CameraEdits,
    CamerasConnectOrUpdateRequest,
    ConnectCamerasResponse,
    createDefaultCameraConfig,
    DetectCamerasRequest,
    DetectCamerasResponse,
} from './cameras-types';
import {selectConnectedCameras, selectSelectedCameraConfigs} from './cameras-selectors';
import {selectIsAnyRecording} from '../recording/recording-slice';
import {
    loadPersistedCameraSettings,
    PersistedCameraSettingsMap,
    savePersistedCameraSettings,
} from './camera-settings-storage';

export const detectCameras = createAsyncThunk<
    Camera[],
    DetectCamerasRequest | undefined,
    { state: RootState }
>(
    'cameras/detect',
    async (request = { filterVirtual: true }, {getState}) => {
        const response = await serverClient().responses.cameras_detect_endpoint_skellycam_camera_detect_post({query:{filter_virtual:request.filterVirtual},});

        if (!response.ok) {
            throw new Error(`Failed to detect cameras: ${response.statusText}`);
        }

        const data: DetectCamerasResponse = await response.json();

        // Load persisted settings from localStorage
        let persisted: PersistedCameraSettingsMap = {};
        try {
            persisted = loadPersistedCameraSettings();
        } catch {
            // Storage was corrupted and has been cleared — proceed with defaults
        }

        const detectedIds = new Set(data.cameras.map(c => c.camera_id));

        // Prune persisted entries for cameras that are no longer detected.

        const prunedPersisted: PersistedCameraSettingsMap = {};
        for (const [id, settings] of Object.entries(persisted)) {
            if (detectedIds.has(id)) {
                prunedPersisted[id] = settings;
            }
        }
        savePersistedCameraSettings(prunedPersisted);

        // The initial APP_STATE can arrive before detection finishes. Preserve
        // its live-camera state instead of waiting for another server change.
        const liveConfigs = new Map(getState().connection.cameraGroups
            .filter(group => group.alive)
            .flatMap(group => Object.entries(group.configs)));

        return data.cameras.map((serverCamera): Camera => {
            const cameraId = serverCamera.camera_id;
            const saved = prunedPersisted[cameraId];

            const defaultConfig = createDefaultCameraConfig(
                cameraId,
                serverCamera.index,
                serverCamera.name,
            );

            // An already-running camera is authoritative when reconnecting.
            // Saved preferences apply when opening a camera, not when inspecting it.
            // (in-memory state for an already-known camera is merged in by the
            // reducer, using the state at fulfillment time rather than this
            // stale dispatch-time snapshot)
            const liveConfig = liveConfigs.get(cameraId) as CameraConfig | undefined;
            const desiredConfig: CameraConfig = liveConfig ? {...liveConfig} : saved
                ? { ...defaultConfig, ...saved.desiredConfig }
                : { ...defaultConfig };

            const selected: boolean = saved?.selected ?? true;
            const realtimeEnabled: boolean = saved?.realtimeEnabled ?? true;

            return {
                id: cameraId,
                name: serverCamera.name,
                index: serverCamera.index,
                actualConfig: liveConfig ?? defaultConfig,
                desiredConfig,
                hasConfigMismatch: false,
                connectionStatus: liveConfigs.has(cameraId) ? 'connected' : 'available',
                selected,
                realtimeEnabled,
                deviceInfo: {
                    vendorId: serverCamera.vendor_id,
                    productId: serverCamera.product_id,
                    supportedModes: serverCamera.supported_modes ?? [],
                    usbVersion: serverCamera.usb_version ?? null,
                },
                metrics: undefined,
            };
        });
    }
);

/** A request takes these changes along. The server replaces the group of the cameras in `restarting` for it. */
export const cameraSettingsSent = createAction<{edits: CameraEdits; restarting: string[]; recommending: string[]}>('cameras/settingsSent');

const APPLY_TIMEOUT_MS = 15_000;
// Opening cameras takes much longer: the server itself gives up on one after 30 s and says why.
// Recommending an exposure tries eight of them on every camera.
const LONG_TIMEOUT_MS = 60_000;

let requests = new AbortController();
let lastRequest: Promise<unknown> = Promise.resolve();

/** The server takes one request at a time. Waiting here keeps that out of the time limit, and each one reads what the one before it changed. */
function inTurn<T>(send: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const {signal} = requests;
    const turn = lastRequest.then(() => {
        signal.throwIfAborted();
        return send(signal);
    });
    // An answer is in the store only after the thunk has returned it.
    lastRequest = turn.catch(() => undefined).then(() => new Promise(resolve => setTimeout(resolve)));
    return turn;
}

/** The server is gone or closes its cameras: a late answer would bring back a group that has ended, and the next request must not wait for it. */
export function abandonCameraRequests(): void {
    requests.abort();
    requests = new AbortController();
    lastRequest = Promise.resolve();
}

/** For a request that builds on what the cameras run. Fails when they are closed or the server is gone meanwhile. */
export const cameraRequestsAnswered = (): Promise<void> => inTurn(async () => undefined);

async function sendCameraConfigs(request: CamerasConnectOrUpdateRequest, timeoutMs: number, abandoned: AbortSignal): Promise<ConnectCamerasResponse> {
    const late = new AbortController();
    const timeout = setTimeout(() => late.abort(new Error(`The server did not answer within ${timeoutMs / 1000} s`)), timeoutMs);
    let response: Response;
    try {
        response = await serverClient().responses.camera_group_apply_post_endpoint_skellycam_camera_group_apply_post({
            headers: {'Content-Type': 'application/json'}, body: request, signal: AbortSignal.any([late.signal, abandoned]),
        });
    } finally {
        clearTimeout(timeout);
    }

    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.detail || 'Failed to connect to cameras');
    }

    return response.json() as Promise<ConnectCamerasResponse>;
}

/** Opens the checked cameras as one group. When one runs already, its cameras restart if others are checked or a resolution is new. */
export const camerasConnectOrUpdate = createAsyncThunk<
    ConnectCamerasResponse,
    void,
    { state: RootState }
>(
    'cameras/connect',
    (_, { getState, dispatch }) => inTurn(async signal => {
        const state = getState();
        const cameraConfigs = {...selectSelectedCameraConfigs(state)};

        if (Object.keys(cameraConfigs).length === 0) {
            throw new Error('No cameras selected for connection');
        }

        const {members, added, misfits, needsRestart, isRecording} = selectCameraGroup(state);
        if (isRecording) throw new Error('Stop the recording first');
        // The server closes the group that runs before it finds out.
        if (misfits.length > 0) throw new Error(misfits.map(({index}) => `Camera ${index} does not have the frame rate of the group at its resolution.`).join(' '));
        for (const {id} of added) cameraConfigs[id] = {...cameraConfigs[id], framerate: members[0].desiredConfig.framerate};
        dispatch(cameraSettingsSent({
            edits: Object.fromEntries(Object.keys(cameraConfigs).map(id => [id, state.cameras.unsentEdits[id] ?? {}])),
            restarting: needsRestart ? members.map(({id}) => id) : [],
            recommending: [],
        }));
        return sendCameraConfigs({ camera_configs: cameraConfigs, backend: state.cameras.backend }, LONG_TIMEOUT_MS, signal);
    })
);

/** Sends the running cameras their changed settings. Which cameras run, and at which resolution, stays as it is. */
async function sendLiveSettings(state: RootState, dispatch: Dispatch, recommending: string[], signal: AbortSignal): Promise<ConnectCamerasResponse | null> {
    const running = selectConnectedCameras(state), edits = selectUnsentLiveEdits(state);
    // For cameras that are closed by the time it arrives, the server would open a new group. A turn ends a recording.
    if (state.cameras.isClosing || selectIsAnyRecording(state) || running.length === 0 || Object.keys(edits).length + recommending.length === 0) return null;
    dispatch(cameraSettingsSent({edits, restarting: [], recommending}));
    return sendCameraConfigs({
        backend: state.cameras.backend,
        camera_configs: Object.fromEntries(running.map(({id, actualConfig}) => [id, {...actualConfig, ...edits[id],
            ...(recommending.includes(id) && {exposure_mode: 'RECOMMEND'})}])),
    }, recommending.length > 0 ? LONG_TIMEOUT_MS : APPLY_TIMEOUT_MS, signal);
}

export const applyCameraSettings = createAsyncThunk<ConnectCamerasResponse | null, void, { state: RootState }>(
    'cameras/applySettings',
    (_, {getState, dispatch}) => inTurn(signal => sendLiveSettings(getState(), dispatch, [], signal))
);

export const recommendExposure = createAsyncThunk<ConnectCamerasResponse | null, string[], { state: RootState }>(
    'cameras/recommendExposure',
    (cameraIds, {getState, dispatch}) => inTurn(signal => sendLiveSettings(getState(), dispatch, cameraIds, signal))
);

/** Connect the chosen cameras, after looking for cameras when none are known yet. Tells whether they are connected. */
export const connectCameras = (): AppThunk<Promise<boolean>> => async (dispatch, getState) => {
    const {cameras, filterVirtualCameras} = getState().cameras;
    if (cameras.length === 0) {
        const detection = await dispatch(detectCameras({filterVirtual: filterVirtualCameras}));
        if (detectCameras.rejected.match(detection)) return false;
    }
    return camerasConnectOrUpdate.fulfilled.match(await dispatch(camerasConnectOrUpdate()));
};

export const closeCameras = createAsyncThunk<void, void, { state: RootState }>(
    'cameras/close',
    async () => {
        const response = await serverClient().responses.close_all_camera_groups_skellycam_camera_group_close_all_delete();

        if (!response.ok) {
            throw new Error(`Failed to close cameras: ${response.statusText}`);
        }
    }
);

export const pauseUnpauseCameras = createAsyncThunk<boolean, void, { state: RootState }>(
    'cameras/pause',
    async (_, {getState}) => {
        const response = await serverClient().responses.pause_camera_groups_skellycam_camera_group_all_pause_put({headers: {'Content-Type': 'application/json'}, body: {paused: !getState().cameras.isPaused}});

        if (!response.ok) {
            throw new Error(`Failed to pause/unpause cameras: ${response.statusText}`);
        }
        return (await response.json()).paused;
    }
);
