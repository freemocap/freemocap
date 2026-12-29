import {electronIpc} from '@/services/electron-ipc/electron-ipc';
import type {AppThunk} from '@/store/root-state-types';
import {activeRecordingSet, splitParentAndName} from './active-recording-slice';
import type {RecordingLayoutPresetName} from './layout-presets/layout-presets';

/** Makes this recording the one that Playback shows. */
export function recordingOpened({path, layoutPreset}: {path: string; layoutPreset?: RecordingLayoutPresetName}) {
    const place = splitParentAndName(path);
    if (!place) throw new Error(`Not the folder of a recording: ${path}`);
    return activeRecordingSet({...place, origin: 'browsed', layoutPreset});
}

/** Asks for the folder of a recording and opens it. Tells whether one was picked. */
export const chooseRecording = (): AppThunk<Promise<boolean>> => async (dispatch, getState) => {
    if (!electronIpc) throw new Error('A folder can only be picked in the desktop app');
    const folder: string | null = await electronIpc.fileSystem.selectDirectory.mutate({defaultPath: getState().activeRecording.baseDirectory});
    if (!folder) return false;
    dispatch(recordingOpened({path: folder}));
    return true;
};
