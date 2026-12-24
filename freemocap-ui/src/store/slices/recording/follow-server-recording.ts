import type {serverStateReceived} from '../connection/connection-slice';

export interface ServerFollowedRecording {
    isRecording: boolean;
    recordingProgress: number;
    /** Whether the last state from the server had a recording in progress. */
    serverRecording: boolean;
}

/** End a calibration or mocap recording that stopped by another way than its own button.
 * Only the change from recording to not recording counts: a state sent before the start can arrive after it.
 */
export function followServerRecording(state: ServerFollowedRecording, action: ReturnType<typeof serverStateReceived>): void {
    const recording = Object.values(action.payload.state.camera_groups).some(group => group.recording_in_progress);
    if (state.serverRecording && !recording) {
        state.isRecording = false;
        state.recordingProgress = 0;
    }
    state.serverRecording = recording;
}
