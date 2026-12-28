import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {encode} from 'cbor-x';
import {decodeMessage, MessageDecoder} from './cbor-codec';
import type {AppStateMessage, CalibrationCapture, FrameMessage} from './message-contract';
import {TransportService} from './TransportService';
import {LoadedCalibrationSchema} from '@freemocap/client/recording';

const golden = (name: string) => decodeMessage(readFileSync(`src/services/server/transport/__fixtures__/${name}`));

function calibrationFrame(): FrameMessage {
    const message = golden('message_calibration_frame_golden.bin');
    assert.ok(message?.kind === 'frame');
    return message;
}

function plainFrame(): FrameMessage {
    const message = golden('message_frame_golden.bin');
    assert.ok(message?.kind === 'frame');
    return message;
}

function received(service: TransportService, frame: FrameMessage): void {
    service['handleFrame'](new MessageDecoder().decode(encode(frame)) as FrameMessage);
}

test('one frame of a calibration recording says everything the calibration view shows', () => {
    const frame = calibrationFrame();
    assert.deepEqual(frame.cameras.map(camera => camera.match_kind), ['estimated', 'unmatched']);
    const capture = frame.calibration_capture;
    assert.ok(capture);
    assert.deepEqual(capture.board, {squares_x: 7, squares_y: 5, square_length_mm: 58, seen: true});
    assert.deepEqual(capture.pairs, [{camera_ids: ['cam-golden-0', 'cam-golden-1'], shared_views: 12}]);
    assert.deepEqual(capture.ground_plane, {still_frames: 4, longest_still_frames: 11, needed_frames: 10, applied: true, set_by_user: true});
    assert.equal(capture.problem, undefined);
    const [placed, waiting] = capture.cameras;
    assert.deepEqual([placed.id, placed.sees_board, placed.shared_views, placed.placed], ['cam-golden-0', true, 12, true]);
    assert.deepEqual([placed.median_error_px, placed.p90_error_px], [0.5, 1.5]);
    assert.deepEqual([placed.trace.cell_px, placed.trace.columns, placed.trace.rows], [4, 5, 3]);
    assert.equal(placed.position_estimates.byteLength, 2 * 3 * 4);
    assert.deepEqual([waiting.placed, waiting.median_error_px, waiting.position_estimates.byteLength], [false, undefined, 0]);
});

test('a trace whose bytes do not match its cells is a defect, not a picture', () => {
    const frame = calibrationFrame();
    const camera = frame.calibration_capture!.cameras[0];
    camera.trace = {...camera.trace, rows: 40};
    assert.throws(() => decodeMessage(encode(frame)));
});

test('subscribers get the capture with every frame and learn when it is over', () => {
    const service = new TransportService({url: 'ws://localhost/websocket/connect'});
    const seen: Array<CalibrationCapture | null> = [];
    service.subscribeToCalibrationCapture(capture => seen.push(capture));
    received(service, plainFrame());
    assert.equal(seen.length, 0, 'nothing to say while no calibration is recorded');
    received(service, calibrationFrame());
    received(service, calibrationFrame());
    received(service, plainFrame());
    received(service, plainFrame());
    assert.deepEqual(seen.map(capture => capture?.pairs[0].shared_views ?? null), [12, 12, null]);
    received(service, calibrationFrame());
    service.reset();
    assert.equal(seen.at(-1), null, 'a lost connection leaves nothing behind');
    assert.equal(service.getLatestCalibrationCapture(), null);
});

test('the application state names the recording that is running and what it is', () => {
    const message = golden('message_calibration_state_golden.bin') as AppStateMessage;
    assert.equal(message.kind, 'app_state');
    assert.deepEqual(message.state.capture, {
        kind: 'calibration', recording_name: 'golden_calibration',
        recording_path: '/recordings/golden_calibration', started_at: 1766700000.25,
    });
    assert.equal(message.state.realtime_pipelines[0].board_only, true);
    assert.equal(message.state.realtime_pipelines[0].ground_plane_set, true);
    const idle = decodeMessage(encode({kind: 'app_state', version: 0, timestamp: 0, sequence: 0, server_pid: 1,
        state: {camera_groups: {}, realtime_pipelines: [{id: 'live', camera_group_id: 'group', camera_ids: [], alive: true}]}})) as AppStateMessage;
    assert.equal(idle.state.capture, undefined);
    assert.equal(idle.state.realtime_pipelines[0].board_only, false);
    assert.equal(idle.state.realtime_pipelines[0].ground_plane_set, false);
});

test('a calibration from an older version has no errors or shared views per camera', () => {
    const calibration = (extra: object) => LoadedCalibrationSchema.parse({path: 'calibration.toml', mtimeMs: 1, cameras: [], metadata: {
        board: {squares_x: 7, squares_y: 5, square_length_mm: 58, marker_length_ratio: .8, aruco_dictionary_enum: 2, aruco_marker_length_mm: 46.4},
        reprojection_error_px: .4, initial_cost: 0, final_cost: .4, n_iterations: 0, solver_time_seconds: 1,
        n_observations_used: 1, n_observations_rejected: 0, aligned: false, solver_method: null, recording_info: null,
        alignment_method: null, alignment_recording_id: null, alignment_result: null, transformation_history: [], ...extra,
    }}).metadata;
    const old = calibration({});
    assert.deepEqual([old.camera_reprojection_errors, old.camera_shared_views, old.camera_pair_shared_views], [[], [], []]);
    const current = calibration({
        camera_reprojection_errors: [{camera_id: '0', corners: 900, median_px: .4, p90_px: 1.1}],
        camera_shared_views: [{camera_id: '0', frames: 142}],
        camera_pair_shared_views: [{camera_ids: ['0', '1'], frames: 45}],
    });
    assert.equal(current.camera_reprojection_errors[0].p90_px, 1.1);
    assert.equal(current.camera_shared_views[0].frames, 142);
    assert.deepEqual(current.camera_pair_shared_views[0].camera_ids, ['0', '1']);
});
