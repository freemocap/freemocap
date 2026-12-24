// cameras-slice.ts
import {createSlice, PayloadAction} from '@reduxjs/toolkit';
import {
    areConfigsEqual,
    Camera,
    CameraConfig,
    CameraBackend,
    CamerasState,
    createDefaultCameraConfig,
    extractConfigSettings,
    reconcileDetectedCameras,
} from './cameras-types';
import {camerasConnectOrUpdate, cameraSettingsSent, closeCameras, detectCameras, pauseUnpauseCameras, recommendExposureSent,} from './cameras-thunks';
import {serverStateReceived, serverDisconnected} from '../connection/connection-slice';
import {
    buildPersistedEntry,
    clearPersistedCameraSettings,
    loadPersistedCameraSettings,
    PersistedCameraSettingsMap,
    savePersistedCameraSettings,
} from './camera-settings-storage';
import {loadFromStorage, saveToStorage} from '../../persistence';
import {IS_MAC} from '@/utils/platform';

// Persist all current camera desired configs + selection to localStorage
function persistAllCameraSettings(state: CamerasState): void {
    // On macOS, cameras that are unplugged right now keep their saved settings.
    let settingsMap: PersistedCameraSettingsMap = {};
    try {
        if (IS_MAC) settingsMap = {...loadPersistedCameraSettings()};
    } catch {
        // Corrupt storage was cleared; the current cameras are saved again below.
    }
    for (const camera of state.cameras) {
        settingsMap[camera.id] = buildPersistedEntry(camera.desiredConfig, camera.selected, camera.realtimeEnabled);
    }
    savePersistedCameraSettings(settingsMap);
}

function editDesiredConfig(state: CamerasState, camera: Camera, edit: Partial<CameraConfig>): void {
    camera.desiredConfig = {...camera.desiredConfig, ...edit};
    camera.hasConfigMismatch = !areConfigsEqual(camera.actualConfig, camera.desiredConfig);
    state.unsentEdits[camera.id] = {...state.unsentEdits[camera.id], ...edit};
}

const initialState: CamerasState = {
    backend: loadFromStorage<unknown>('cameras.backend', null) === 'rust' ? 'rust' : 'python',
    cameras: [],
    isPaused: false,
    isLoading: false,
    autoApply: true,
    filterVirtualCameras: loadFromStorage('cameras.filterVirtualCameras', true),
    unsentEdits: {},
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
                if (!camera.selected) {
                    camera.realtimeEnabled = false;
                }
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
            if (camera) {
                editDesiredConfig(state, camera, action.payload.config);
            }
            persistAllCameraSettings(state);
        },


        configCopiedToAll: (state, action: PayloadAction<string>) => {
            const sourceCamera = state.cameras.find(cam => cam.id === action.payload);
            if (!sourceCamera) return;

            // Extract copyable settings (exclude identity fields)
            const settings = extractConfigSettings(sourceCamera.desiredConfig);

            state.cameras.forEach(camera => {
                if (camera.id !== action.payload) {
                    editDesiredConfig(state, camera, settings);
                }
            });
            persistAllCameraSettings(state);
        },

        recommendExposureForAll: (state) => {
            state.cameras.forEach(camera => {
                if (camera.deviceInfo.manualExposure === false) return;
                editDesiredConfig(state, camera, {exposure_mode: 'RECOMMEND'});
            });
            persistAllCameraSettings(state);
        },

        autoApplyToggled: (state) => {
            state.autoApply = !state.autoApply;
        },

        filterVirtualCamerasToggled: (state) => {
            state.filterVirtualCameras = !state.filterVirtualCameras;
        },

        savedSettingsCleared: (state) => {
            clearPersistedCameraSettings();
            for (const camera of state.cameras) {
                const defaultConfig = createDefaultCameraConfig(
                    camera.id,
                    camera.index,
                    camera.name,
                );
                editDesiredConfig(state, camera, extractConfigSettings(defaultConfig));
                camera.desiredConfig = defaultConfig;
                camera.selected = true;
                camera.realtimeEnabled = true;
                camera.hasConfigMismatch = !areConfigsEqual(camera.actualConfig, defaultConfig);
            }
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

            // ========== Recommend Exposure Sent ==========
            .addCase(recommendExposureSent, (state) => {
                state.cameras.forEach(camera => {
                    if (camera.desiredConfig.exposure_mode === 'RECOMMEND') {
                        camera.desiredConfig = { ...camera.desiredConfig, exposure_mode: 'MANUAL' };
                    }
                });
                persistAllCameraSettings(state);
            })

            // ========== Connect Cameras ==========
            .addCase(cameraSettingsSent, (state) => {
                state.unsentEdits = {};
            })
            .addCase(camerasConnectOrUpdate.pending, (state) => {
                state.isLoading = true;
                state.error = null;
            })
            .addCase(camerasConnectOrUpdate.fulfilled, (state, action) => {
                state.isLoading = false;
                // Update both actual and desired configs from server response
                Object.entries(action.payload.camera_configs).forEach(
                    ([cameraId, config]) => {
                        const camera = state.cameras.find(cam => cam.id === cameraId);
                        if (camera) {
                            camera.actualConfig = config as CameraConfig;
                            camera.desiredConfig = { ...config as CameraConfig, ...state.unsentEdits[cameraId] };
                            camera.hasConfigMismatch = !areConfigsEqual(camera.actualConfig, camera.desiredConfig);
                            camera.connectionStatus = 'connected';
                        }
                    }
                );
                persistAllCameraSettings(state);
            })
            .addCase(camerasConnectOrUpdate.rejected, (state, action) => {
                state.isLoading = false;
                // Rejected with a value: the cameras were closed while this waited, so nothing was sent.
                if (!action.meta.rejectedWithValue) state.error = action.error.message || 'Failed to connect to cameras';
            })


            // ========== Close Cameras ==========
            .addCase(closeCameras.fulfilled, (state) => {
                state.cameras.forEach(camera => {
                    camera.connectionStatus = 'available';
                    camera.metrics = undefined;
                    camera.hasConfigMismatch = false;
                });
                state.isPaused = false;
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
                            // Preserve explicit edits awaiting Apply, while keeping observed
                            // settings current. Equal snapshots must not replace object identities.
                            if (!camera.hasConfigMismatch && !areConfigsEqual(camera.desiredConfig, config)) {
                                camera.desiredConfig = {...config};
                            }
                            if (!areConfigsEqual(camera.actualConfig, config)
                                || camera.actualConfig.camera_index !== config.camera_index
                                || camera.actualConfig.camera_name !== config.camera_name) camera.actualConfig = config;
                            camera.desiredConfig.camera_index = config.camera_index;
                            camera.desiredConfig.camera_name = config.camera_name;
                            camera.index = config.camera_index;
                            camera.name = config.camera_name;
                            camera.hasConfigMismatch = !areConfigsEqual(camera.desiredConfig, config);
                        }
                    }
                }
                state.cameras.forEach(camera => {
                    camera.connectionStatus = connectedIds.has(camera.id) ? 'connected' : 'available';
                });
                state.isPaused = anyPaused;
            })

            // On websocket disconnect, reset to "not connected" so nothing goes stale.
            .addCase(serverDisconnected, (state) => {
                state.cameras.forEach(camera => {
                    camera.connectionStatus = 'available';
                    camera.metrics = undefined;
                    camera.hasConfigMismatch = false;
                });
                state.isPaused = false;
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
    recommendExposureForAll,
    autoApplyToggled,
    filterVirtualCamerasToggled,
    savedSettingsCleared,
} = cameraSlice.actions;
