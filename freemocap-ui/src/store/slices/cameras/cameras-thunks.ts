import {serverClient} from '@/services/server/sdk';
// cameras-thunks.ts
import {createAction, createAsyncThunk, Dispatch} from '@reduxjs/toolkit';
import {RootState} from '../../root-state-types';
import {serverUrls} from '@/services';
import {IS_MAC} from '@/utils/platform';
import {
    Camera,
    CameraConfig,
    CamerasConnectOrUpdateRequest,
    ConnectCamerasResponse,
    createDefaultCameraConfig,
    DetectCamerasRequest,
    DetectCamerasResponse,
} from './cameras-types';
import {selectSelectedCameraConfigs} from './cameras-selectors';
import {
    loadPersistedCameraSettings,
    PersistedCameraSettingsMap,
    savePersistedCameraSettings,
} from './camera-settings-storage';

// Dispatched before a connect request that includes RECOMMEND mode cameras.
// Handled by the slice to optimistically flip RECOMMEND → MANUAL so the UI
// clears immediately and the listener doesn't re-trigger during the long request.
export const recommendExposureSent = createAction('cameras/recommendExposureSent');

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
        if (!IS_MAC) {
            // Only macOS keeps the settings of cameras that are unplugged.
            const detectedIds = new Set(data.cameras.map(camera => camera.camera_id));
            persisted = Object.fromEntries(Object.entries(persisted).filter(([id]) => detectedIds.has(id)));
            savePersistedCameraSettings(persisted);
        }

        // The initial APP_STATE can arrive before detection finishes. Preserve
        // its live-camera state instead of waiting for another server change.
        const liveConfigs = new Map(getState().connection.cameraGroups
            .filter(group => group.alive)
            .flatMap(group => Object.entries(group.configs)));

        return data.cameras.map((serverCamera): Camera => {
            const cameraId = serverCamera.camera_id;
            const saved = persisted[cameraId];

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
                    manualExposure: serverCamera.manual_exposure ?? null,
                },
                metrics: undefined,
            };
        });
    }
);

// Dispatched as a request takes its settings from the store.
export const cameraSettingsSent = createAction('cameras/settingsSent');

const APPLY_TIMEOUT_MS = 15_000;
// The exposure recommendation tries several exposures on every camera.
const RECOMMEND_TIMEOUT_MS = 60_000;

let lastApply: Promise<unknown> = Promise.resolve();
let closeCount = 0;

export const camerasConnectOrUpdate = createAsyncThunk<
    ConnectCamerasResponse,
    void,
    { state: RootState; rejectValue: 'cameras closed' }
>(
    'cameras/connect',
    async (_, { getState, dispatch, rejectWithValue }) => {
        // The server applies one request at a time. Waiting here keeps that wait out of the timeout,
        // and stops settings from before an exposure recommendation from undoing its result.
        const closesBefore = closeCount;
        const previous = lastApply;
        let finished!: () => void;
        lastApply = new Promise<void>(resolve => { finished = resolve; });
        try {
            await previous;
            if (closeCount !== closesBefore) return rejectWithValue('cameras closed');
            return await applyCameraSettings(getState(), dispatch);
        } finally {
            // The result reaches the store after this returns; the next request must read it.
            setTimeout(finished);
        }
    }
);

async function applyCameraSettings(state: RootState, dispatch: Dispatch): Promise<ConnectCamerasResponse> {
    const cameraConfigs = selectSelectedCameraConfigs(state);

    if (Object.keys(cameraConfigs).length === 0) {
        throw new Error('No cameras selected for connection');
    }

    const hasRecommend = Object.values(cameraConfigs).some(
        c => c.exposure_mode === 'RECOMMEND'
    );

    const request: CamerasConnectOrUpdateRequest = { camera_configs: cameraConfigs, backend: state.cameras.backend };

    dispatch(cameraSettingsSent());
    // Optimistically flip RECOMMEND → MANUAL before the request goes out so
    // the UI clears immediately and the listener won't queue another call.
    if (hasRecommend) {
        dispatch(recommendExposureSent());
    }

    const timeoutMs = hasRecommend ? RECOMMEND_TIMEOUT_MS : APPLY_TIMEOUT_MS;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await serverClient().responses.camera_group_apply_post_endpoint_skellycam_camera_group_apply_post({headers: { 'Content-Type': 'application/json' }, body: request, signal: controller.signal});

        if (!response.ok) {
            const error = await response.json();
            throw new Error(error.detail || 'Failed to connect to cameras');
        }

        return await response.json() as ConnectCamerasResponse;
    } catch (error) {
        if (controller.signal.aborted) {
            throw new Error(`The cameras did not finish applying these settings within ${timeoutMs / 1000} seconds. `
                + 'They may still be starting. If they do not appear, check their cables and connect them again.');
        }
        throw error;
    } finally {
        clearTimeout(timeout);
    }
}


export const closeCameras = createAsyncThunk<void, void, { state: RootState }>(
    'cameras/close',
    async () => {
        closeCount += 1;
        const response = await serverClient().responses.close_all_camera_groups_skellycam_camera_group_close_all_delete();

        if (!response.ok) {
            throw new Error(`Failed to close cameras: ${response.statusText}`);
        }
    }
);

// Detection leaves streaming cameras as they are, so one that is stuck needs a new connection.
// Only macOS reconnects; other systems just detect.
export const refreshCameras = createAsyncThunk<void, DetectCamerasRequest, { state: RootState }>(
    'cameras/refresh',
    async (request, {dispatch, getState}) => {
        const reconnects = IS_MAC && getState().cameras.cameras.some(camera => camera.connectionStatus === 'connected');
        if (reconnects) await dispatch(closeCameras()).unwrap();
        await dispatch(detectCameras(request));
        if (reconnects && getState().cameras.cameras.some(camera => camera.selected)) {
            await dispatch(camerasConnectOrUpdate()).unwrap();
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
