import {createSelector} from '@reduxjs/toolkit';
import type {RootState} from '../../root-state-types';
import {selectIsAnyRecording} from '../recording/recording-slice';
import {selectCameras, selectConnectedCameras} from './cameras-selectors';
import {type Camera, type CameraEdits, LIVE_SETTINGS} from './cameras-types';
import {hasMode} from './capture-modes';

const isLive = ([setting]: [string, unknown]): boolean => (LIVE_SETTINGS as readonly string[]).includes(setting);

export const selectUnsentLiveEdits = createSelector(
    [(state: RootState) => state.cameras.unsentEdits],
    (unsentEdits): CameraEdits => Object.fromEntries(Object.entries(unsentEdits)
        .map(([cameraId, edits]) => [cameraId, Object.fromEntries(Object.entries(edits).filter(isLive))])
        .filter(([, edits]) => Object.keys(edits).length > 0)),
);

/** Changes that go out by themselves, and have not yet. */
export const hasChangesToSend = (state: RootState): boolean =>
    state.cameras.autoApply && Object.keys(selectUnsentLiveEdits(state)).length > 0;

export interface CameraGroup {
    members: Camera[];
    rest: Camera[];
    /** These three wait for "Update group", because the cameras restart for them. */
    added: Camera[];
    removed: Camera[];
    resized: Camera[];
    needsRestart: boolean;
    /** Those that do not have the frame rate of the group at their resolution. The server would lose the group over them. */
    misfits: Camera[];
    /** Settings were changed that go out only with "Update group", because Auto-apply is off. */
    isUnsent: boolean;
    isConnecting: boolean;
    isRestarting: boolean;
    isClosing: boolean;
    isRecording: boolean;
    /** Nothing that changes the images can be set right now. */
    isLocked: boolean;
    recommending: string[];
}

export const selectCameraGroup = createSelector([
    selectCameras,
    selectConnectedCameras,
    (state: RootState) => state.cameras.restarting,
    (state: RootState) => state.cameras.recommending,
    // Real-time processing opens the cameras by itself.
    (state: RootState) => state.cameras.isConnecting || (state.realtime.applyPending && selectConnectedCameras(state).length === 0),
    (state: RootState) => state.cameras.isClosing,
    // From the click on Start, or a setting could still reach the cameras in the middle of the recording.
    (state: RootState) => selectIsAnyRecording(state) || state.recording.pendingOperation?.type === 'start',
    (state: RootState) => !state.cameras.autoApply && Object.keys(selectUnsentLiveEdits(state)).length > 0,
], (cameras, connected, restarting, recommending, isConnecting, isClosing, isRecording, isUnsent): CameraGroup => {
    const sorted = [...cameras].sort((a, b) => a.index - b.index);
    const members = sorted.filter(camera => connected.length > 0 ? connected.includes(camera) : restarting.includes(camera.id));
    const rest = sorted.filter(camera => !members.includes(camera));
    const added = members.length > 0 ? rest.filter(({selected}) => selected) : [];
    const removed = members.filter(({selected}) => !selected);
    const resized = members.filter(({selected, desiredConfig: {resolution: next}, actualConfig: {resolution: now}}) =>
        selected && (next.width !== now.width || next.height !== now.height));
    const framerate = members[0]?.desiredConfig.framerate;
    return {
        members, rest, added, removed, resized, isUnsent, isConnecting, isClosing, isRecording, recommending,
        needsRestart: added.length + removed.length + resized.length > 0,
        misfits: [...added, ...resized].filter(camera => !hasMode(camera, camera.desiredConfig.resolution, framerate)),
        isRestarting: restarting.length > 0,
        isLocked: isRecording || isConnecting || isClosing || recommending.length > 0,
    };
});
