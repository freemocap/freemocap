// cameras-slice.ts
import {createSlice, isAnyOf, PayloadAction} from '@reduxjs/toolkit';
import {
    areConfigsEqual,
    Camera,
    CameraConfig,
    CameraBackend,
    CamerasState,
    createDefaultCameraConfig,
    DEFAULT_CAMERA_FRAMERATE,
    reconcileDetectedCameras,
} from './cameras-types';
import {commonFramerates, resolutionEdit} from './capture-modes';
import {applyCameraSettings, camerasConnectOrUpdate, cameraSettingsSent, closeCameras, detectCameras, pauseUnpauseCameras, recommendExposure} from './cameras-thunks';
import {serverStateReceived, serverDisconnected} from '../connection/connection-slice';
import {
    buildPersistedEntry,
    clearPersistedCameraSettings,
    PersistedCameraSettingsMap,
    savePersistedCameraSettings,
} from './camera-settings-storage';
import {loadFromStorage, saveToStorage} from '../../persistence';

// Persist all current camera desired configs + selection to localStorage
function persistAllCameraSettings(state: CamerasState): void {
    const settingsMap: PersistedCameraSettingsMap = {};
    for (const camera of state.cameras) {
        settingsMap[camera.id] = buildPersistedEntry(camera.desiredConfig, camera.selected, camera.realtimeEnabled);
    }
    savePersistedCameraSettings(settingsMap);
}

const isConnected = (camera: Camera): boolean => camera.connectionStatus === 'connected';

function editDesiredConfig(state: CamerasState, camera: Camera, edit: Partial<CameraConfig>): void {
    camera.desiredConfig = {...camera.desiredConfig, ...edit};
    camera.hasConfigMismatch = !areConfigsEqual(camera.actualConfig, camera.desiredConfig);
    if (isConnected(camera)) state.unsentEdits[camera.id] = {...state.unsentEdits[camera.id], ...edit};
}

/** Show what the server runs, except where it does not know yet what was changed here. */
function followServer(state: CamerasState, camera: Camera): void {
    const desired = {...camera.actualConfig, ...state.sentEdits[camera.id], ...state.unsentEdits[camera.id]};
    if (!areConfigsEqual(camera.desiredConfig, desired)) camera.desiredConfig = desired;
    camera.hasConfigMismatch = !areConfigsEqual(camera.actualConfig, camera.desiredConfig);
}

/** A camera that does not run is opened with its desired settings, so there is nothing to send it. */
function dropEditsOfStoppedCameras(state: CamerasState): void {
    for (const camera of state.cameras) if (!isConnected(camera)) delete state.unsentEdits[camera.id];
}

const initialState: CamerasState = {
    backend: loadFromStorage<unknown>('cameras.backend', null) === 'rust' ? 'rust' : 'python',
    cameras: [],
    isPaused: false,
    isLoading: false,
    isConnecting: false,
    isClosing: false,
    autoApply: true,
    filterVirtualCameras: loadFromStorage('cameras.filterVirtualCameras', true),
    groupId: null,
    unsentEdits: {},
    sentEdits: {},
    restarting: [],
    recommending: [],
    error: null,
};

export const cameraSlice = createSlice({
    name: 'cameras',
    initialState,
    reducers: {
        cameraErrorCleared: (state) => {
            state.error = null;
        },
        cameraBackendSelected: (state, action: PayloadAction<CameraBackend>) => {
            if (!state.isLoading && !state.cameras.some(camera => camera.connectionStatus === 'connected')) {
                state.backend = action.payload;
                saveToStorage('cameras.backend', action.payload);
            }
        },
        // ========== Selection ==========
        cameraSelectionToggled: (state, action: PayloadAction<string>) => {
            const camera = state.cameras.find(cam => cam.id === action.payload);
            if (camera) {
                camera.selected = !camera.selected;
                camera.desiredConfig.use_this_camera = camera.selected;
                camera.realtimeEnabled = camera.selected;
            }
            persistAllCameraSettings(state);
        },

        cameraRealtimeToggled: (state, action: PayloadAction<string>) => {
            const camera = state.cameras.find(cam => cam.id === action.payload);
            if (camera) {
                camera.realtimeEnabled = !camera.realtimeEnabled;
            }
            persistAllCameraSettings(state);
        },

        // ========== Configuration ==========
        // User updates desired config
        cameraDesiredConfigUpdated: (
            state,
            action: PayloadAction<{
                cameraId: string;
                config: Partial<CameraConfig>
            }>
        ) => {
            const camera = state.cameras.find(
                cam => cam.id === action.payload.cameraId
            );
            if (camera) editDesiredConfig(state, camera, action.payload.config);
            persistAllCameraSettings(state);
        },

        // The frame rate is one of the whole group, so it is not copied from camera to camera.
        configCopiedToAll: (state, action: PayloadAction<string>) => {
            const sourceCamera = state.cameras.find(cam => cam.id === action.payload);
            if (!sourceCamera) return;
            const {rotation, exposure_mode, exposure, resolution} = sourceCamera.desiredConfig;
            for (const camera of state.cameras) {
                if (camera.id !== action.payload) editDesiredConfig(state, camera, {rotation, exposure_mode, exposure, ...resolutionEdit(camera, resolution)});
            }
            persistAllCameraSettings(state);
        },

        autoApplyToggled: (state) => {
            state.autoApply = !state.autoApply;
        },

        filterVirtualCamerasToggled: (state) => {
            state.filterVirtualCameras = !state.filterVirtualCameras;
        },

        // Which cameras are in the group is not one of their settings, so it stays.
        savedSettingsCleared: (state) => {
            clearPersistedCameraSettings();
            for (const camera of state.cameras) {
                const {rotation, exposure_mode, exposure, resolution} = createDefaultCameraConfig(camera.id, camera.index, camera.name);
                editDesiredConfig(state, camera, {rotation, exposure_mode, exposure, ...resolutionEdit(camera, resolution, DEFAULT_CAMERA_FRAMERATE)});
            }
            const members = state.cameras.filter(isConnected);
            if (commonFramerates(members).includes(DEFAULT_CAMERA_FRAMERATE)) {
                for (const camera of members) editDesiredConfig(state, camera, {framerate: DEFAULT_CAMERA_FRAMERATE});
            }
            persistAllCameraSettings(state);
        },


    },

    extraReducers: (builder) => {
        builder
            // ========== Detect Cameras ==========
            .addCase(detectCameras.pending, (state) => {
                state.isLoading = true;
                state.error = null;
            })
            .addCase(detectCameras.fulfilled, (state, action) => {
                state.isLoading = false;
                state.cameras = reconcileDetectedCameras(state.cameras, action.payload);
                persistAllCameraSettings(state);
            })
            .addCase(detectCameras.rejected, (state, action) => {
                state.isLoading = false;
                state.error = action.error.message || 'Failed to detect cameras';
            })

            // ========== Connect Cameras ==========
            .addCase(cameraSettingsSent, (state, {payload: {edits, restarting, recommending}}) => {
                state.sentEdits = edits;
                state.restarting = restarting;
                state.recommending = recommending;
                for (const [cameraId, sent] of Object.entries(edits)) {
                    for (const setting of Object.keys(sent)) delete state.unsentEdits[cameraId]?.[setting as keyof CameraConfig];
                }
            })
            .addCase(camerasConnectOrUpdate.pending, (state) => {
                state.isLoading = true;
                state.isConnecting = true;
            })
            // ========== Close Cameras ==========
            .addCase(closeCameras.pending, (state) => {
                state.isClosing = true;
            })
            .addCase(closeCameras.rejected, (state) => {
                state.isClosing = false;
            })
            .addCase(closeCameras.fulfilled, (state) => {
                state.cameras.forEach(camera => {
                    camera.connectionStatus = 'available';
                    camera.metrics = undefined;
                    camera.hasConfigMismatch = false;
                });
                state.isClosing = false;
                state.isPaused = false;
                state.groupId = null;
                state.unsentEdits = {};
            })

            // ========== Pause / Unpause Cameras ==========
            .addCase(pauseUnpauseCameras.fulfilled, (state, action) => {
                state.isPaused = action.payload;
            })

            // ========== Server state snapshot (authoritative) ==========
            // Reconcile observed connection + pause state from the pushed snapshot.
            .addCase(serverStateReceived, (state, action) => {
                const group = Object.values(action.payload.state.camera_groups)[0];
                if (group) state.backend = group.backend ?? 'python';
                const groups = Object.values(action.payload.state.camera_groups);
                const running = groups.find(({alive}) => alive);
                if (running || state.restarting.length === 0) state.groupId = running?.id ?? null;
                if (!running) state.isClosing = false;
                const connectedIds = new Set<string>();
                let anyPaused = false;
                for (const group of groups) {
                    if (group.paused) anyPaused = true;
                    if (group.alive) {
                        for (const [cameraId, receivedConfig] of Object.entries(group.configs)) {
                            connectedIds.add(cameraId);
                            const config = receivedConfig as CameraConfig;
                            const camera = state.cameras.find(item => item.id === cameraId);
                            if (!camera) {
                                state.cameras.push({id: cameraId, index: config.camera_index,
                                    name: config.camera_name, actualConfig: config, desiredConfig: {...config},
                                    hasConfigMismatch: false, connectionStatus: 'connected', selected: true,
                                    realtimeEnabled: true, deviceInfo: {}});
                                continue;
                            }
                            // Equal snapshots must not replace object identities.
                            if (!areConfigsEqual(camera.actualConfig, config)
                                || camera.actualConfig.camera_index !== config.camera_index
                                || camera.actualConfig.camera_name !== config.camera_name) camera.actualConfig = config;
                            followServer(state, camera);
                            camera.desiredConfig.camera_index = config.camera_index;
                            camera.desiredConfig.camera_name = config.camera_name;
                            camera.index = config.camera_index;
                            camera.name = config.camera_name;
                        }
                    }
                }
                state.cameras.forEach(camera => {
                    camera.connectionStatus = connectedIds.has(camera.id) ? 'connected' : 'available';
                });
                dropEditsOfStoppedCameras(state);
                state.isPaused = anyPaused;
            })

            // On websocket disconnect, reset to "not connected" so nothing goes stale.
            .addCase(serverDisconnected, (state) => {
                state.cameras.forEach(camera => {
                    camera.connectionStatus = 'available';
                    camera.metrics = undefined;
                    camera.hasConfigMismatch = false;
                });
                state.isLoading = false;
                state.isConnecting = false;
                state.isClosing = false;
                state.isPaused = false;
                state.groupId = null;
                state.unsentEdits = {};
                state.sentEdits = {};
                state.restarting = [];
                state.recommending = [];
            })

            .addMatcher(isAnyOf(camerasConnectOrUpdate.pending, applyCameraSettings.pending, recommendExposure.pending), (state) => {
                state.error = null;
            })
            .addMatcher(isAnyOf(camerasConnectOrUpdate.fulfilled, applyCameraSettings.fulfilled, recommendExposure.fulfilled), (state, action) => {
                if (!action.payload) return;
                const {group_id, camera_configs} = action.payload;
                state.groupId = group_id;
                state.sentEdits = {};
                for (const camera of state.cameras) {
                    const config = camera_configs[camera.id];
                    camera.connectionStatus = config ? 'connected' : 'available';
                    if (!config) continue;
                    camera.actualConfig = config;
                    followServer(state, camera);
                }
                persistAllCameraSettings(state);
            })
            .addMatcher(isAnyOf(camerasConnectOrUpdate.rejected, applyCameraSettings.rejected, recommendExposure.rejected), (state, action) => {
                // What waited for "Update group" goes on waiting. Anything else shows again what the cameras run.
                if (camerasConnectOrUpdate.rejected.match(action)) {
                    for (const [cameraId, sent] of Object.entries(state.sentEdits)) {
                        state.unsentEdits[cameraId] = {...sent, ...state.unsentEdits[cameraId]};
                    }
                }
                state.sentEdits = {};
                dropEditsOfStoppedCameras(state);
                for (const camera of state.cameras) if (isConnected(camera)) followServer(state, camera);
                // One that was abandoned has nothing to explain.
                if (!action.meta.aborted) state.error = action.error.message || 'The cameras did not take the settings';
            })
            .addMatcher(isAnyOf(camerasConnectOrUpdate.fulfilled, camerasConnectOrUpdate.rejected), (state) => {
                state.isLoading = false;
                state.isConnecting = false;
                state.restarting = [];
            })
            .addMatcher(isAnyOf(recommendExposure.fulfilled, recommendExposure.rejected), (state) => {
                state.recommending = [];
            });
    },
});

export const {
    cameraErrorCleared,
    cameraBackendSelected,
    cameraSelectionToggled,
    cameraRealtimeToggled,
    cameraDesiredConfigUpdated,
    configCopiedToAll,
    autoApplyToggled,
    filterVirtualCamerasToggled,
    savedSettingsCleared,
} = cameraSlice.actions;
