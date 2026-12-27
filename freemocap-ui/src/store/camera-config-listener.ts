import {createListenerMiddleware, isAnyOf} from '@reduxjs/toolkit';
import {selectUnsentLiveEdits} from './slices/cameras/camera-group';
import {autoApplyToggled, cameraDesiredConfigUpdated, configCopiedToAll, savedSettingsCleared} from './slices/cameras/cameras-slice';
import {abandonCameraRequests, applyCameraSettings, closeCameras} from './slices/cameras/cameras-thunks';
import {serverDisconnected} from './slices/connection/connection-slice';
import type {RootState} from './root-state-types';

export const cameraConfigListenerMiddleware = createListenerMiddleware();

const hasSettingsToApply = (state: RootState): boolean =>
    state.cameras.autoApply && Object.keys(selectUnsentLiveEdits(state)).length > 0;

// Sends what the running cameras can take over without a restart. A new resolution waits for "Update group".
cameraConfigListenerMiddleware.startListening({
    matcher: isAnyOf(cameraDesiredConfigUpdated, configCopiedToAll, savedSettingsCleared, autoApplyToggled),
    effect: async (_, api) => {
        if (!hasSettingsToApply(api.getState() as RootState)) return;
        // Rapid changes become one request, with the last value.
        api.cancelActiveListeners();
        await api.delay(350);
        if (hasSettingsToApply(api.getState() as RootState)) void api.dispatch(applyCameraSettings() as never);
    },
});

cameraConfigListenerMiddleware.startListening({
    matcher: isAnyOf(serverDisconnected, closeCameras.pending),
    effect: abandonCameraRequests,
});
