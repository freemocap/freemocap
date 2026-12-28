import type {ThunkDispatch, UnknownAction} from '@reduxjs/toolkit';
import type {RootState} from '@/store/root-state-types';
import type {TaskRegistrySnapshot} from './transport/message-contract';
import {taskSnapshotReceived, PipelinePhase, PipelineType} from '@/store/slices/pipelines/pipelines-slice';
import {fetchPlaybackBundle, recordingPlaybackInvalidated} from '@/store/slices/playback-data/playback-data-slice';
import {loadCalibrationForRecording} from '@/store/slices/calibration/calibration-thunks';

export function applyTaskSnapshot(
    snapshot: TaskRegistrySnapshot,
    before: RootState['pipelines'],
    dispatch: ThunkDispatch<RootState, unknown, UnknownAction>,
): void {
    if (before.serverInstanceId === snapshot.server_instance_id && snapshot.revision <= before.registryRevision) return;
    dispatch(taskSnapshotReceived(snapshot));
    for (const owner of snapshot.recording_owners) {
        dispatch(recordingPlaybackInvalidated({recordingId: owner.recording.recording_name,
            recordingParentDirectory: owner.recording.base_directory}));
    }
    for (const owner of before.recordingOwners) {
        if (!snapshot.recording_owners.some(item => item.recording.full_path === owner.recording.full_path)) {
            void dispatch(fetchPlaybackBundle({recordingId: owner.recording.recording_name,
                recordingParentDirectory: owner.recording.base_directory}));
        }
    }
    const sameServer = before.serverInstanceId === snapshot.server_instance_id;
    const isFirstSnapshot = !sameServer || before.registryRevision < 0;
    for (const task of snapshot.tasks) {
        if (!task.recording || (task.task_type !== PipelineType.MOCAP && task.task_type !== PipelineType.CALIBRATION)) continue;
        const recording = task.recording;
        const previous = sameServer ? before.activePipelines[task.task_id] : undefined;
        const previouslyTerminal = previous !== undefined && (
            previous.taskStatus !== undefined
                ? !['queued', 'running'].includes(previous.taskStatus)
                : previous.phase === PipelinePhase.COMPLETE || previous.phase === PipelinePhase.FAILED
        );
        const blocked = snapshot.recording_owners.some(owner => owner.recording.full_path === recording.full_path);
        const wasBlocked = before.recordingOwners.some(owner => owner.recording.full_path === recording.full_path);
        // What had ended before this window connected is no news. Loading it would send this window's settings to the server.
        const isNews = previous === undefined ? !isFirstSnapshot : !previouslyTerminal;
        if (task.status === 'complete' && isNews && task.task_type === PipelineType.CALIBRATION) {
            void dispatch(loadCalibrationForRecording(recording.full_path));
        }
        if (task.status === 'complete' && !blocked && (!previouslyTerminal || wasBlocked)) {
            void dispatch(fetchPlaybackBundle({recordingId: recording.recording_name,
                recordingParentDirectory: recording.base_directory}));
        }
        const isTerminal = !['queued', 'running'].includes(task.status);
        const alreadyDismissed = sameServer && Boolean(before.dismissedBasePipelineIds?.includes(task.task_id));
        const supersededOnHydrate = isTerminal && !previous && snapshot.tasks.some(
            other => other.task_type === task.task_type && ['queued', 'running'].includes(other.status),
        );
        // Terminal tasks remain in later server snapshots; skip replaying them so
        // dismissed errors and finished states do not reappear over new runs.
        if (isTerminal && (previouslyTerminal || alreadyDismissed || supersededOnHydrate)) continue;
        if (task.task_type === PipelineType.MOCAP) {
            dispatch({type: 'mocap/posthocProgressReceived', payload: task.progress});
        } else if (task.status !== 'cancelled') {
            // The server reports a cancelled job as failed, but there is nothing to tell whoever cancelled it.
            dispatch({type: 'calibration/calibrationPipelineProgressReceived', payload: task.progress});
        }
    }
}
