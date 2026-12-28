// cameras-slice.ts
import {createSlice, PayloadAction} from '@reduxjs/toolkit';
import {
    areConfigsEqual,
    CameraConfig,
    CameraBackend,
    CamerasState,
    createDefaultCameraConfig,
    extractConfigSettings,
    reconcileDetectedCameras,
} from './cameras-types';
import {camerasConnectOrUpdate, closeCameras, detectCameras, pauseUnpauseCameras, recommendExposureSent,} from './cameras-thunks';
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

const initialState: CamerasState = {
    backend: loadFromStorage<unknown>('cameras.backend', null) === 'rust' ? 'rust' : 'python',
    cameras: [],
    isPaused: false,
    isLoading: false,
    isConnecting: false,
    autoApply: true,
    filterVirtualCameras: loadFromStorage('cameras.filterVirtualCameras', true),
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
            if (camera) {
                camera.desiredConfig = { ...camera.desiredConfig, ...action.payload.config };
                // Check if there's now a mismatch
                camera.hasConfigMismatch = !areConfigsEqual(camera.actualConfig, camera.desiredConfig);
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
                    camera.desiredConfig = {
                        ...camera.desiredConfig,
                        ...settings
                    };
                    camera.hasConfigMismatch = !areConfigsEqual(camera.actualConfig, camera.desiredConfig);
                }
            });
            persistAllCameraSettings(state);
        },

        recommendExposureForAll: (state) => {
            state.cameras.forEach(camera => {
                camera.desiredConfig = { ...camera.desiredConfig, exposure_mode: 'RECOMMEND' };
                camera.hasConfigMismatch = !areConfigsEqual(camera.actualConfig, camera.desiredConfig);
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
            .addCase(camerasConnectOrUpdate.pending, (state) => {
                state.isLoading = true;
                state.isConnecting = true;
                state.error = null;
            })
            .addCase(camerasConnectOrUpdate.fulfilled, (state, action) => {
                state.isLoading = false;
                state.isConnecting = false;
                // Update both actual and desired configs from server response
                Object.entries(action.payload.camera_configs).forEach(
                    ([cameraId, config]) => {
                        const camera = state.cameras.find(cam => cam.id === cameraId);
                        if (camera) {
                            camera.actualConfig = config as CameraConfig;
                            camera.desiredConfig = { ...config as CameraConfig };
                            camera.hasConfigMismatch = false;
                            camera.connectionStatus = 'connected';
                        }
                    }
                );
                persistAllCameraSettings(state);
            })
            .addCase(camerasConnectOrUpdate.rejected, (state, action) => {
                state.isLoading = false;
                state.isConnecting = false;
                state.error = action.error.message || 'Failed to connect to cameras';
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
