import type {RootState} from '../../root-state-types';
import {selectIsAnyRecording} from '../recording/recording-slice';
import {selectHasConnectedCameras} from './cameras-selectors';

/** Playback has no use for live cameras, and they slow the processing of a recording. A recording always finishes first. */
export const selectPlaybackClosesCameras = (state: RootState): boolean =>
    selectHasConnectedCameras(state) && !selectIsAnyRecording(state) && state.recording.pendingOperation === null;
