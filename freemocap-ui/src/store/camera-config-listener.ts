import {createListenerMiddleware, isAnyOf} from '@reduxjs/toolkit';
import {hasChangesToSend} from './slices/cameras/camera-group';
import {autoApplyToggled, cameraDesiredConfigUpdated, configCopiedToAll, savedSettingsCleared} from './slices/cameras/cameras-slice';
import {abandonCameraRequests, applyCameraSettings, closeCameras} from './slices/cameras/cameras-thunks';
import {serverDisconnected} from './slices/connection/connection-slice';
import {selectIsAnyRecording} from './slices/recording/recording-slice';
import type {RootState} from './root-state-types';

export const cameraConfigListenerMiddleware = createListenerMiddleware();

const changesSettings = isAnyOf(cameraDesiredConfigUpdated, configCopiedToAll, savedSettingsCleared, autoApplyToggled);

// Sends what the running cameras can take over without a restart. A new resolution waits for "Update group".
cameraConfigListenerMiddleware.startListening({
    // Nothing is sent during a recording, so its end counts too.
    predicate: (action, state, before) => changesSettings(action)
        || (selectIsAnyRecording(before as RootState) && !selectIsAnyRecording(state as RootState)),
    effect: async (_, api) => {
        if (!hasChangesToSend(api.getState() as RootState)) return;
        // Rapid changes become one request, with the last value.
        api.cancelActiveListeners();
        await api.delay(350);
        if (hasChangesToSend(api.getState() as RootState)) void api.dispatch(applyCameraSettings() as never);
    },
});

cameraConfigListenerMiddleware.startListening({
    matcher: isAnyOf(serverDisconnected, closeCameras.pending),
    effect: abandonCameraRequests,
});
