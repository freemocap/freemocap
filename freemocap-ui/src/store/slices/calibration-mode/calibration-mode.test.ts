import assert from 'node:assert/strict';
import {test, beforeEach} from 'node:test';
import {store} from '@/store';
import {serverDisconnected, serverStateReceived} from '@/store/slices/connection/connection-slice';
import {taskSnapshotReceived} from '@/store/slices/pipelines/pipelines-slice';
import {calibrationLoadedFromBundle} from '@/store/slices/calibration/calibration-slice';
import {startCalibrationRecording, stopCalibrationRecording} from '@/store/slices/calibration/calibration-thunks';
import type {LoadedCalibration} from '@/store/slices/calibration/calibration-types';
import type {TaskRegistrySnapshot} from '@/services/server/transport/message-contract';
import {
    CalibrationPhase, calibrationModeClosed, calibrationModeOpened, calibrationRecordingLeft,
    selectCalibrationJob, selectCalibrationModeOpen, selectCalibrationPhase, selectFinishedCalibration,
} from '.';

// The store asks the server for live tracking by itself. That must not reach an app that happens to run.
globalThis.fetch = async () => { throw new TypeError('no server'); };

const PATH = 'C:\\recordings\\2026-12-26_calibration';
const SERVER = '00000000-0000-4000-8000-00000000000';
let revision = 0;

const serverState = ({capture = null, boardOnly = false, serverTime = 1000}: {
    capture?: null | {kind?: string; path?: string; startedAt?: number}; boardOnly?: boolean; serverTime?: number;
} = {}) => store.dispatch(serverStateReceived({server_pid: 1, timestamp: serverTime, state: {
    camera_groups: {},
    realtime_pipelines: [{id: 'live', camera_group_id: 'group', camera_ids: ['0'], alive: true, board_only: boardOnly}],
    capture: capture && {kind: capture.kind ?? 'calibration', recording_name: '2026-12-26_calibration',
        recording_path: capture.path ?? PATH, started_at: capture.startedAt ?? 993},
}}));

const jobs = (...statuses: Array<[string, TaskRegistrySnapshot['tasks'][number]['status'], string?]>) => {
    store.dispatch(taskSnapshotReceived({
        server_instance_id: `${SERVER}1`, revision: ++revision, recording_owners: [],
        tasks: statuses.map(([id, status, path = PATH]) => ({
            task_id: id, revision: 1, task_type: 'calibration', status, operations: [], timing: null, cameras: [],
            recording: {base_directory: 'C:\\recordings', recording_name: path.split('\\').at(-1)!, full_path: path},
            progress: {phase: status === 'running' ? 'running_solver' : status, progress_fraction: null, detail: ''},
            created_at: '2026-12-26T00:00:00Z', updated_at: '2026-12-26T00:00:00Z',
        })),
    }));
};
const phase = () => selectCalibrationPhase(store.getState());
const isOpen = () => selectCalibrationModeOpen(store.getState());

beforeEach(() => {
    store.dispatch(serverDisconnected());
    store.dispatch(calibrationModeClosed());
    store.dispatch(serverDisconnected());
    jobs();
});

test('one calibration goes from ready through recording and calibrating to its result', () => {
    serverState();
    store.dispatch(calibrationModeOpened({realtimeWasOn: false}));
    assert.deepEqual([isOpen(), phase()], [true, CalibrationPhase.Ready]);
    serverState({boardOnly: true, capture: {}});
    assert.equal(phase(), CalibrationPhase.Recording);
    store.dispatch(stopCalibrationRecording.fulfilled({success: true, recording_path: PATH}, 'stop', undefined));
    assert.equal(phase(), CalibrationPhase.Calibrating, 'before the server has told about the job');
    serverState({boardOnly: true});
    jobs(['first', 'running']);
    assert.equal(phase(), CalibrationPhase.Calibrating);
    jobs(['first', 'complete']);
    assert.equal(phase(), CalibrationPhase.Calibrated);
    assert.equal(selectCalibrationJob(store.getState())?.basePipelineId, 'first');
});

test('a recordings folder that is reached through a link or a mapped drive is one folder', () => {
    const linked = 'M:\\recordings\\2026-12-26_calibration', real = '\\\\server\\share\\recordings\\2026-12-26_calibration';
    store.dispatch(calibrationModeOpened({realtimeWasOn: false}));
    serverState({boardOnly: true, capture: {path: linked}});
    store.dispatch(stopCalibrationRecording.fulfilled({success: true, recording_path: real}, 'stop', undefined));
    serverState({boardOnly: true});
    jobs(['other', 'complete', 'M:\\recordings\\another_calibration'], ['linked', 'complete', linked]);
    assert.equal(selectCalibrationJob(store.getState())?.basePipelineId, 'linked');
    assert.equal(phase(), CalibrationPhase.Calibrated);
    store.dispatch(calibrationLoadedFromBundle({path: `${real}\\2026-12-26_calibration.toml`} as LoadedCalibration));
    assert.notEqual(selectFinishedCalibration(store.getState()), null);
    store.dispatch(calibrationLoadedFromBundle({path: 'M:\\recordings\\another_calibration\\another.toml'} as LoadedCalibration));
    assert.equal(selectFinishedCalibration(store.getState()), null);
    store.dispatch(calibrationLoadedFromBundle(null));
});

test('a recording that ended without becoming a job leads back to ready in every window, with the reason', () => {
    store.dispatch(calibrationModeOpened({realtimeWasOn: false}));
    serverState({boardOnly: true, capture: {}});
    serverState({boardOnly: true});
    assert.equal(phase(), CalibrationPhase.Calibrating);
    jobs(['never started', 'failed']);
    assert.equal(phase(), CalibrationPhase.Ready);
});

test('the recording time counts from the server\'s start by this window\'s clock', () => {
    const before = Date.now();
    serverState({capture: {startedAt: 993}, serverTime: 1000});
    const startedAtMs = store.getState().connection.capture!.startedAtMs;
    assert.ok(startedAtMs >= before - 7000 && startedAtMs <= Date.now() - 7000, 'it had been running for 7 s');
    serverState({capture: {startedAt: 993}, serverTime: 1012, boardOnly: true});
    assert.equal(store.getState().connection.capture!.startedAtMs, startedAtMs, 'later messages do not move it');
});

test('a calibration recorded from another window opens the view here', () => {
    serverState();
    assert.equal(isOpen(), false);
    serverState({capture: {}});
    assert.deepEqual([isOpen(), phase()], [true, CalibrationPhase.Recording]);
});

test('another kind of recording is none of this view\'s business', () => {
    serverState({capture: {kind: 'mocap'}});
    assert.deepEqual([isOpen(), store.getState().calibration.isRecording], [false, false]);
});

test('a recording that something else stopped is calibrated here too', () => {
    serverState({capture: {}});
    serverState();
    assert.equal(phase(), CalibrationPhase.Calibrating);
    jobs(['job', 'running']);
    assert.equal(phase(), CalibrationPhase.Calibrating);
});

test('a failed or cancelled calibration leads back to ready, and the next one starts afresh', () => {
    store.dispatch(calibrationModeOpened({realtimeWasOn: true}));
    for (const ending of ['failed', 'cancelled'] as const) {
        serverState({capture: {}});
        serverState();
        jobs(['first', ending]);
        assert.equal(phase(), CalibrationPhase.Ready, ending);
        store.dispatch(startCalibrationRecording.fulfilled({success: true}, 'start', undefined));
        assert.equal(phase(), CalibrationPhase.Recording, ending);
        store.dispatch(stopCalibrationRecording.fulfilled({success: true, recording_path: PATH}, 'stop', undefined));
        jobs(['first', ending], ['second', 'running']);
        assert.equal(phase(), CalibrationPhase.Calibrating, `${ending}: the newer job counts`);
        jobs(['first', ending], ['second', 'complete']);
        assert.equal(phase(), CalibrationPhase.Calibrated, ending);
    }
});

test('a stop that fails leaves the recording as it is', () => {
    serverState({capture: {}});
    store.dispatch(stopCalibrationRecording.pending('stop', undefined));
    store.dispatch(stopCalibrationRecording.rejected(new Error('busy'), 'stop', undefined, 'busy'));
    assert.equal(phase(), CalibrationPhase.Recording);
    assert.equal(store.getState().calibration.error, 'busy');
});

test('a stop that failed although the recording did end leads back to ready, or to the job if there is one', () => {
    for (const started of [false, true]) {
        serverState({capture: {}});
        store.dispatch(stopCalibrationRecording.rejected(new Error('disk full'), 'stop', undefined, 'disk full'));
        serverState();
        assert.equal(phase(), CalibrationPhase.Ready);
        if (started) jobs(['job', 'running']);
        assert.equal(phase(), started ? CalibrationPhase.Calibrating : CalibrationPhase.Ready);
    }
});

test('leaving a calibration that never got a job leads back to ready', () => {
    serverState({capture: {}});
    serverState();
    store.dispatch(calibrationRecordingLeft());
    assert.deepEqual([isOpen(), phase()], [true, CalibrationPhase.Ready]);
});

test('a restarted server leaves the view open and ready', () => {
    store.dispatch(calibrationModeOpened({realtimeWasOn: true}));
    serverState({capture: {}, boardOnly: true});
    store.dispatch(serverDisconnected());
    assert.deepEqual([isOpen(), phase()], [true, CalibrationPhase.Ready]);
    serverState();
    assert.deepEqual([isOpen(), phase()], [true, CalibrationPhase.Ready]);
});

test('a dropped connection comes back to the running recording', () => {
    serverState({capture: {}, boardOnly: true});
    store.dispatch(serverDisconnected());
    serverState({capture: {}, boardOnly: true});
    assert.equal(phase(), CalibrationPhase.Recording);
});

test('a reloaded window finds its way back to the calibration the server is working on', () => {
    serverState({boardOnly: true});
    assert.deepEqual([isOpen(), phase()], [true, CalibrationPhase.Ready], 'the server tracks only the board for this view');
    jobs(['earlier', 'complete', 'C:\\recordings\\earlier'], ['running', 'running']);
    assert.equal(phase(), CalibrationPhase.Calibrating);
    jobs(['earlier', 'complete', 'C:\\recordings\\earlier'], ['running', 'complete']);
    assert.equal(phase(), CalibrationPhase.Calibrated);
});

test('closing the view wins over what the server still says for a moment', () => {
    serverState({boardOnly: true});
    store.dispatch(calibrationModeClosed());
    serverState({boardOnly: true, serverTime: 1001});
    assert.equal(isOpen(), false);
});

test('a calibration made from imported videos does not take over the view', () => {
    serverState();
    store.dispatch(calibrationModeOpened({realtimeWasOn: true}));
    jobs(['imported', 'running', 'C:\\recordings\\imported']);
    assert.equal(phase(), CalibrationPhase.Ready);
});
