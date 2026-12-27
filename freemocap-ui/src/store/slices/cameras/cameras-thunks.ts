import {serverClient} from '@/services/server/sdk';
// cameras-thunks.ts
import {createAction, createAsyncThunk} from '@reduxjs/toolkit';
import type {AppThunk, RootState} from '../../root-state-types';
import {serverUrls} from '@/services';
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

export const camerasConnectOrUpdate = createAsyncThunk<
    ConnectCamerasResponse,
    void,
    { state: RootState }
>(
    'cameras/connect',
    async (_, { getState, dispatch }) => {
        const state = getState();
        const cameraConfigs = selectSelectedCameraConfigs(state);

        if (Object.keys(cameraConfigs).length === 0) {
            throw new Error('No cameras selected for connection');
        }

        const hasRecommend = Object.values(cameraConfigs).some(
            c => c.exposure_mode === 'RECOMMEND'
        );

        const request: CamerasConnectOrUpdateRequest = { camera_configs: cameraConfigs, backend: state.cameras.backend };

        // Optimistically flip RECOMMEND → MANUAL before the request goes out so
        // the UI clears immediately and the listener won't queue another call.
        if (hasRecommend) {
            dispatch(recommendExposureSent());
        }

        // RECOMMEND triggers a slow backend algorithm; give it enough time.
        // Opening cameras takes much longer than re-applying config to running
        // ones: the server itself gives up on one after 30 s and says why.
        const anyConnected = state.cameras.cameras.some(c => c.connectionStatus === 'connected');
        const timeoutMs = hasRecommend || !anyConnected ? 60_000 : 3_000;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(new Error(`The server did not answer within ${timeoutMs / 1000} s`)), timeoutMs);
        let response: Response;
        try {
            response = await serverClient().responses.camera_group_apply_post_endpoint_skellycam_camera_group_apply_post({headers: { 'Content-Type': 'application/json' }, body: request, signal: controller.signal});
        } finally {
            clearTimeout(timeout);
        }

        if (!response.ok) {
            const error = await response.json();
            throw new Error(error.detail || 'Failed to connect to cameras');
        }

        return response.json() as Promise<ConnectCamerasResponse>;
    }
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
