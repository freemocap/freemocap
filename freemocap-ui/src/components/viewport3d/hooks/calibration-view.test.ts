import assert from 'node:assert/strict';
import {test} from 'node:test';
import '@/store';
import type {CalibratedCamera, CalibrationCapture} from '@/services/server/transport/message-contract';
import type {LoadedCalibration} from '@/store/slices/calibration/calibration-types';
import {CalibrationPhase} from '@/store/slices/calibration-mode';
import {frustumCorners} from '../helpers/calibration-view';
import {calibrationView} from './CalibrationViewForwarder';

const identities = ['a', 'b'].map((id, i) => ({id, label: String(i), color: i ? 'orange' : 'blue'}));
const camera = (id: string, x: number, match_kind: CalibratedCamera['match_kind']): CalibratedCamera => ({
    id, index: 0, rotation: 'none', image_size: [1280, 720], match_kind, calibration_camera_id: id,
    intrinsics: match_kind === 'unmatched' ? null : {fx: 640, fy: 720, cx: 640, cy: 360, k1: 0, k2: 0, p1: 0, p2: 0},
    extrinsics: null, world_position: [x, 0, 0], world_orientation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
});
const capture = {ground_plane: {still_frames: 0, longest_still_frames: 12, needed_frames: 10, applied: true}, cameras: [
    {id: 'a', position_estimates: new Uint8Array(new Float32Array([1, 2, 3, 4, 5, 6]).buffer)},
]} as unknown as CalibrationCapture;
const finished = {path: 'new.toml', cameras: [camera('a', 300, 'exact'), camera('b', 400, 'exact')], metadata: {aligned: false}} as unknown as LoadedCalibration;
const base = {identities, live: [], livePath: 'old.toml', capture: null, finished: null, isAligned: false, checks: {}, held: null};
const places = (view: ReturnType<typeof calibrationView>) => view.cameras.map(({id, position}) => [id, position[0]]);

test('a camera is drawn about as large as it is', () => {
    const [{x, y, z}] = frustumCorners([1, .5]);
    assert.deepEqual([x, y, z], [-75, -37.5, 75]);
});

test('before recording, the cameras stand where the calibration in use puts them', () => {
    const live = [camera('a', 100, 'geometry'), camera('b', 0, 'unmatched')];
    const view = calibrationView({...base, phase: CalibrationPhase.Ready, live,
        checks: {a: {sees: true, medianPx: null, p90Px: null}}});
    assert.deepEqual(places(view), [['a', 100]], 'a camera the calibration does not know is not drawn');
    assert.deepEqual([view.cameras[0].color, view.cameras[0].seesBoard], ['blue', true]);
    assert.deepEqual(view.cameras[0].halfView, [1, .5]);
    assert.deepEqual([view.onGroundPlane, view.calibrationPath], [false, 'old.toml']);
    assert.equal(calibrationView({...base, phase: CalibrationPhase.Ready, live, isAligned: true}).onGroundPlane, true);
});

test('while recording only the estimate counts, then it stays until the result is there', () => {
    const old = [camera('a', 100, 'geometry'), camera('b', 200, 'geometry')];
    const recording = calibrationView({...base, phase: CalibrationPhase.Recording, capture, live: old});
    assert.deepEqual(places(recording), [], 'the last frame before the recording still has the old calibration');
    const estimated = calibrationView({...base, phase: CalibrationPhase.Recording, capture,
        live: [camera('a', 150, 'estimated'), camera('b', 0, 'unmatched')]});
    assert.deepEqual(places(estimated), [['a', 150]]);
    assert.deepEqual([...estimated.cameras[0].positionEstimates], [1, 2, 3, 4, 5, 6]);
    assert.equal(estimated.onGroundPlane, true);
    const calibrating = calibrationView({...base, phase: CalibrationPhase.Calibrating, live: old, held: estimated});
    assert.deepEqual(places(calibrating), [['a', 150]]);
    assert.equal(calibrating.onGroundPlane, true);
    const loading = calibrationView({...base, phase: CalibrationPhase.Calibrated, live: old, held: calibrating, isAligned: true});
    assert.deepEqual(places(loading), [['a', 150]], 'never back to the old calibration');
    const calibrated = calibrationView({...base, phase: CalibrationPhase.Calibrated, live: old, held: loading, finished});
    assert.deepEqual(places(calibrated), [['a', 300], ['b', 400]]);
    assert.equal(calibrated.onGroundPlane, false);
    assert.deepEqual([recording, estimated, calibrating, loading, calibrated].map(({calibrationPath}) => calibrationPath),
        [null, null, null, null, 'new.toml'], 'the result can stand elsewhere than the estimate');
});
