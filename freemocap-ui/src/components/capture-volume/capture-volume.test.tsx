import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {Provider} from 'react-redux';
import type {CalibratedCamera, CalibrationCheck} from '@/services/server/transport/message-contract';
import {store} from '@/store';
import {calibrationLoadedFromBundle} from '@/store/slices/calibration/calibration-slice';
import {loadMostRecentCalibration} from '@/store/slices/calibration/calibration-thunks';
import type {LoadedCalibration} from '@/store/slices/calibration/calibration-types';
import {calibrationModeClosed, calibrationModeOpened} from '@/store/slices/calibration-mode';
import {calibrationCheckReceived, camerasReceived} from '@/store/slices/camera-layout';
import {detectCameras} from '@/store/slices/cameras/cameras-thunks';
import {createDefaultCameraConfig, type Camera} from '@/store/slices/cameras/cameras-types';
import {serverDisconnected, serverStateReceived, wsConnectionChanged} from '@/store/slices/connection/connection-slice';
import {CalibrationNotice} from './CalibrationNotice';
import {CaptureVolumePanel} from './CaptureVolumePanel';

Object.assign(globalThis, {localStorage: {getItem: () => null, setItem: () => undefined}});
// The store asks the server for live tracking by itself. That must not reach an app that happens to run.
globalThis.fetch = async () => { throw new TypeError('no server'); };

const DAY = 86_400_000;
const html = (element: React.ReactNode) => renderToStaticMarkup(<Provider store={store}>{element}</Provider>);
const text = (element: React.ReactNode) => html(element).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const panel = <CaptureVolumePanel problem={null} help="(i)" menu={<b>Load</b>} board={<b>Board</b>} advanced="Alignment"/>;
const notice = <CalibrationNotice/>;
const isFilled = () => html(panel).includes('capture-volume-calibrate is-next');

const camera = (id: string, index: number, connectionStatus: Camera['connectionStatus']): Camera => {
    const config = createDefaultCameraConfig(id, index, 'Camera');
    return {id, index, name: 'Camera', actualConfig: config, desiredConfig: config, hasConfigMismatch: false, connectionStatus,
        selected: true, realtimeEnabled: true, deviceInfo: {}};
};
const connect = (...ids: string[]) => store.dispatch(detectCameras.fulfilled(ids.map(id => camera(id, 'abcdef'.indexOf(id), 'connected')), 'detect', undefined));
const load = (ageDays: number, ids = 'abc') => store.dispatch(calibrationLoadedFromBundle({
    path: 'C:\\calibrations\\walk.toml', mtimeMs: Date.now() - ageDays * DAY,
    cameras: [...ids].map((id, index) => ({id, index})), metadata: {reprojection_error_px: .31, recording_info: null},
} as unknown as LoadedCalibration));
const live = (alive = true) => store.dispatch(serverStateReceived({server_pid: 1, timestamp: 1, state: {camera_groups: {}, realtime_pipelines:
    [{id: 'live', camera_group_id: 'group', camera_ids: ['a'], alive, board_only: false}]}}));
const measured = (check: Partial<CalibrationCheck>) => store.dispatch(calibrationCheckReceived(
    {reprojection_error_px: 3.04, is_high: false, checked_camera_ids: ['a', 'b', 'c'], nudges: [], ...check}));

beforeEach(() => {
    store.dispatch(serverDisconnected());
    store.dispatch(wsConnectionChanged(true));
    store.dispatch(calibrationModeClosed());
    store.dispatch(calibrationCheckReceived(null));
    store.dispatch(camerasReceived([]));
    store.dispatch(loadMostRecentCalibration.fulfilled(null as unknown as LoadedCalibration, 'load', undefined));
    store.dispatch(calibrationLoadedFromBundle(null));
    connect();
});

test('nothing connected and nothing calibrated: both views say so, and connecting comes first', () => {
    store.dispatch(loadMostRecentCalibration.pending('load', undefined));
    assert.equal(text(panel), 'Capture volume (i) Calibrate Capture Volume Load Board Alignment', 'nothing is claimed before the server answers');
    assert.equal(text(notice), '');
    store.dispatch(calibrationLoadedFromBundle(null));
    assert.equal(text(panel), 'Capture volume (i) Not calibrated Calibrate Capture Volume Load Board Alignment');
    assert.equal(text(notice), 'No calibration Calibrate Capture Volume');
    assert.equal(isFilled(), false);
    connect('a', 'b', 'c');
    assert.equal(isFilled(), true);
});

test('an old calibration is named by its age, with its cameras and the error it was made with', () => {
    load(12.4);
    assert.match(text(panel), /^Capture volume \(i\) Old calibration Age 12 days Cameras 0 1 2 Reprojection error 0\.3 px when calibrated Calibrate/);
    assert.equal(text(notice), 'Calibration is 12 days old Calibrate Capture Volume');
    assert.match(html(panel), /title="[^"]*walk\.toml"/);
    load(.1);
    assert.match(text(panel), /Calibrated Age 2 hours/);
    assert.equal(text(notice), '');
});

test('what live tracking measures takes the place of the old number, and of the age', () => {
    load(12);
    live();
    connect('a', 'b', 'c');
    measured({});
    assert.match(text(panel), / Calibrated Age 12 days Cameras 0 1 2 Reprojection error 3\.0 px Calibrate/);
    assert.equal(text(notice), '');
    assert.equal(isFilled(), false);
    live(false);
    assert.match(text(panel), /Old calibration .* 0\.3 px when calibrated/, 'nothing is measured once live tracking has stopped');
});

test('a high error names the camera, and the nudge that brings it back', () => {
    load(1);
    live();
    connect('a', 'b', 'c');
    measured({is_high: true, reprojection_error_px: 7.12, checked_camera_ids: [], nudges: [
        {camera_id: 'b', right_degrees: 1.24, up_degrees: -.6, clockwise_degrees: .05, reprojection_error_px: 2.1}]});
    const hint = 'Nudge it 1.2° right and 0.6° down, seen from behind the camera. Reprojection error after that: 2.1 px.';
    assert.match(text(panel), /High reprojection error Age 1 day Cameras 0 1 2 Reprojection error 7\.1 px Camera 1 Bumped or moved\? Nudge/);
    assert.ok(text(panel).includes(hint));
    assert.equal(text(notice), `Reprojection error is high: 7.1 px Camera 1 bumped or moved? ${hint} Calibrate Capture Volume`);
    assert.equal(isFilled(), true);
    measured({is_high: true, reprojection_error_px: 40, checked_camera_ids: []});
    assert.match(text(panel), /40\.0 px Cameras Bumped or moved\? Calibrate/);
    assert.equal(text(notice), 'Reprojection error is high: 40.0 px Cameras bumped or moved? Calibrate Capture Volume');
});

test('a connected camera that was not calibrated is named', () => {
    load(1, 'ab');
    connect('a', 'b', 'f');
    assert.match(text(panel), /Cameras don’t match Age 1 day Cameras 0 1 Not calibrated 5 Reprojection/);
    assert.equal(text(notice), 'Not in this calibration: Camera 5 Calibrate Capture Volume');
    live();
    connect('d', 'e');
    assert.equal(text(notice), 'The cameras don’t match this calibration Calibrate Capture Volume');
    store.dispatch(camerasReceived([{id: 'd', index: 3, match_kind: 'geometry', calibration_camera_id: 'a'},
        {id: 'e', index: 4, match_kind: 'geometry', calibration_camera_id: 'b'}] as CalibratedCamera[]));
    assert.match(text(panel), /Calibrated Age 1 day Cameras 3 4 Reprojection/, 'the server found out which camera is which');
});

test('a calibrated camera that is unplugged does not take the number of another one', () => {
    load(1);
    store.dispatch(detectCameras.fulfilled([camera('b', 0, 'connected'), camera('c', 1, 'connected')], 'detect', undefined));
    assert.match(text(panel), /Calibrated Age 1 day Cameras 0 1 – Reprojection/);
    assert.match(html(panel), /title="Not connected"/);
});

test('the notice stays out of the way of one camera and of the calibration view', () => {
    connect('a');
    assert.equal(text(notice), '');
    assert.equal(isFilled(), false);
    connect('a', 'b');
    assert.notEqual(text(notice), '');
    store.dispatch(calibrationModeOpened({realtimeWasOn: false}));
    assert.equal(text(notice), '');
});
