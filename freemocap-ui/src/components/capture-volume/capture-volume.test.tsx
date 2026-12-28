import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {Provider} from 'react-redux';
import {MemoryRouter} from 'react-router-dom';
import type {CalibratedCamera, CalibrationCheck} from '@/services/server/transport/message-contract';
import {store} from '@/store';
import {calibrationLoadedFromBundle} from '@/store/slices/calibration/calibration-slice';
import {loadMostRecentCalibration} from '@/store/slices/calibration/calibration-thunks';
import type {LoadedCalibration} from '@/store/slices/calibration/calibration-types';
import {calibrationModeClosed, calibrationModeOpened} from '@/store/slices/calibration-mode';
import {
    calibrationCheckReceived,
    camerasReceived,
    DEFAULT_REPROJECTION_ERROR_THRESHOLD_PX,
    reprojectionErrorThresholdChanged,
} from '@/store/slices/camera-layout';
import {detectCameras} from '@/store/slices/cameras/cameras-thunks';
import {createDefaultCameraConfig, type Camera} from '@/store/slices/cameras/cameras-types';
import {serverDisconnected, serverStateReceived, wsConnectionChanged} from '@/store/slices/connection/connection-slice';
import {CalibrationNotice} from './CalibrationNotice';
import {CalibrationDetails, CaptureVolumePanel} from './CaptureVolumePanel';

Object.assign(globalThis, {localStorage: {getItem: () => null, setItem: () => undefined}});
// The store asks the server for live tracking by itself. That must not reach an app that happens to run.
globalThis.fetch = async () => { throw new TypeError('no server'); };

const DAY = 86_400_000;
const html = (element: React.ReactNode) => renderToStaticMarkup(<Provider store={store}><MemoryRouter>{element}</MemoryRouter></Provider>);
const text = (element: React.ReactNode) => html(element).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const panel = <CaptureVolumePanel/>;
const details = <CalibrationDetails/>;
const notice = <CalibrationNotice/>;
const isFilled = () => html(panel).includes('capture-volume-enter is-next');

const config = (id: string, index = 'abcdef'.indexOf(id)) => createDefaultCameraConfig(id, index, 'Camera');
/** What the server says: which cameras are connected, and whether real-time runs. */
const server = (ids: string, isLive = false) => store.dispatch(serverStateReceived({server_pid: 1, timestamp: 1, state: {
    camera_groups: {group: {id: 'group', configs: Object.fromEntries([...ids].map(id => [id, config(id)])), cameras: {}, alive: true, recording_in_progress: false, paused: false}},
    realtime_pipelines: [{id: 'live', camera_group_id: 'group', camera_ids: [...ids], alive: isLive, board_only: false}]}}));
const live = (ids: string) => server(ids, true);
const load = (ageDays: number, ids = 'abc') => store.dispatch(calibrationLoadedFromBundle({
    path: 'C:\\calibrations\\walk.toml', mtimeMs: Date.now() - ageDays * DAY,
    cameras: [...ids].map((id, index) => ({id, index})), metadata: {reprojection_error_px: .31, recording_info: null},
} as unknown as LoadedCalibration));
const measured = (check: Partial<CalibrationCheck>) => store.dispatch(calibrationCheckReceived(
    {reprojection_error_px: 3.04, is_high: false, nudges: [], ...check}));

beforeEach(() => {
    store.dispatch(serverDisconnected());
    store.dispatch(wsConnectionChanged(true));
    store.dispatch(calibrationModeClosed());
    store.dispatch(calibrationCheckReceived(null));
    store.dispatch(reprojectionErrorThresholdChanged(DEFAULT_REPROJECTION_ERROR_THRESHOLD_PX));
    store.dispatch(camerasReceived([]));
    store.dispatch(loadMostRecentCalibration.fulfilled(null as unknown as LoadedCalibration, 'load', undefined));
    store.dispatch(calibrationLoadedFromBundle(null));
    store.dispatch(detectCameras.fulfilled([], 'detect', undefined));
});

test('without a calibration the section says so, and connecting comes first', () => {
    store.dispatch(loadMostRecentCalibration.pending('load', undefined));
    assert.equal(text(panel), 'Capture volume', 'nothing is claimed before the server answers');
    store.dispatch(calibrationLoadedFromBundle(null));
    assert.equal(text(panel), 'Capture volume Not calibrated Enter Calibration Mode');
    assert.doesNotMatch(html(panel), /aria-expanded/, 'there is nothing to open');
    assert.equal(isFilled(), false);
    server('abc');
    assert.equal(isFilled(), true);
});

test('a calibration that fits is one word until it is opened, however old it is', () => {
    load(800);
    server('abc');
    assert.equal(text(panel), 'Capture volume Calibrated');
    assert.match(html(panel), /<button[^>]*aria-expanded="false"[^>]*>Calibrated/);
    assert.equal(text(notice), '');
});

test('opened, it tells its age, its cameras and its error, and beside that the error of live tracking', () => {
    load(12.4);
    server('abc');
    assert.equal(text(details), 'File walk.toml Open folder Age 12 days Cameras 0 1 2 Reprojection error 0.3 px Error cutoff px');
    assert.match(html(details), /title="[^"]*walk\.toml"/);
    assert.match(html(details), /aria-label="Reprojection error cutoff \(px\)"[^>]*value="15"/);
    live('abc');
    measured({});
    assert.equal(text(details), 'File walk.toml Open folder Age 12 days Cameras 0 1 2 Reprojection error 0.3 px Live reprojection error 3.0 px Error cutoff px');
    assert.equal(text(notice), '');
    server('abc');
    assert.equal(text(details), 'File walk.toml Open folder Age 12 days Cameras 0 1 2 Reprojection error 0.3 px Error cutoff px', 'nothing is measured once live tracking has stopped');
});

test('the notice comes only for missing or unmatched calibrations, never for high reprojection error', () => {
    const problems = {
        'No calibration': () => store.dispatch(calibrationLoadedFromBundle(null)),
        'Not in this calibration: Camera 2': () => load(1, 'ab'),
    };
    for (const [problem, cause] of Object.entries(problems)) {
        server('abc');
        cause();
        assert.equal(text(notice), '', problem);
        live('abc');
        assert.equal(text(notice), `${problem} Enter Calibration Mode`);
    }
    load(1);
    live('abc');
    measured({is_high: true, reprojection_error_px: 25.4});
    assert.equal(text(notice), '', 'high reprojection error stays in the sidebar instead of overlaying the 3D view');
});

test('high reprojection error shows in the sidebar without bumped-camera guesses and respects the cutoff', () => {
    load(1);
    live('abc');
    measured({is_high: true, reprojection_error_px: 18.2});
    assert.match(text(panel), /^Capture volume High reprojection error Enter Calibration Mode$/);
    assert.equal(text(details), 'File walk.toml Open folder Age 1 day Cameras 0 1 2 Reprojection error 0.3 px Live reprojection error 18.2 px Error cutoff px');
    assert.doesNotMatch(text(details), /bumped|moved|nudge/i);
    assert.equal(text(notice), '');
    assert.equal(isFilled(), true);

    store.dispatch(reprojectionErrorThresholdChanged(25));
    assert.equal(text(panel), 'Capture volume Calibrated');
    assert.match(html(details), /aria-label="Reprojection error cutoff \(px\)"[^>]*value="25"/);
    assert.equal(isFilled(), false);

    store.dispatch(reprojectionErrorThresholdChanged(10));
    assert.match(text(panel), /^Capture volume High reprojection error Enter Calibration Mode$/);
});

test('a connected camera that was not calibrated is named', () => {
    load(1, 'ab');
    server('abf');
    assert.match(text(panel), /Cameras don’t match Enter/);
    assert.equal(text(details), 'File walk.toml Open folder Age 1 day Cameras 0 1 Not calibrated 5 Reprojection error 0.3 px Error cutoff px');
    live('abf');
    assert.equal(text(notice), 'Not in this calibration: Camera 5 Enter Calibration Mode');
    live('de');
    assert.equal(text(notice), 'The cameras don’t match this calibration Enter Calibration Mode');
    store.dispatch(camerasReceived([{id: 'd', index: 3, match_kind: 'geometry', calibration_camera_id: 'a'},
        {id: 'e', index: 4, match_kind: 'geometry', calibration_camera_id: 'b'}] as CalibratedCamera[]));
    assert.match(text(panel), / Calibrated$/, 'the server found out which camera is which');
    assert.match(text(details), /Cameras 3 4 Reprojection/);
    assert.equal(text(notice), '');
});

test('a calibrated camera that is unplugged does not take the number of another one', () => {
    load(1);
    store.dispatch(detectCameras.fulfilled([['b', 0], ['c', 1]].map(([id, index]): Camera => ({id: String(id), index: Number(index), name: 'Camera',
        actualConfig: config(String(id), Number(index)), desiredConfig: config(String(id), Number(index)), hasConfigMismatch: false,
        connectionStatus: 'connected', selected: true, realtimeEnabled: true, deviceInfo: {}})), 'detect', undefined));
    assert.match(text(panel), / Calibrated$/);
    assert.match(text(details), /Cameras 0 1 – Reprojection/);
    assert.match(html(details), /title="Not connected"/);
});

test('the notice stays out of the way of one camera and of the calibration view', () => {
    live('a');
    assert.equal(text(notice), '');
    assert.equal(isFilled(), false);
    live('ab');
    assert.notEqual(text(notice), '');
    store.dispatch(calibrationModeOpened({realtimeWasOn: false}));
    assert.equal(text(notice), '');
});

test('the details name the recording it was made from, with its folder and its videos one click away', () => {
    load(1);
    const {loadedCalibration} = store.getState().calibration;
    assert.doesNotMatch(html(details), /Load in playback/, 'a file alone has no videos');
    const from = (recording_directory: string, path: string, recording_name = 'walk') => store.dispatch(calibrationLoadedFromBundle({...loadedCalibration!, path,
        metadata: {...loadedCalibration!.metadata, recording_info: recording_directory === '' ? null : {
            recording_directory, recording_name, recording_start_timestamp: {unix_timestamp_utc: 1}}}} as unknown as LoadedCalibration));
    from('C:\\recordings', 'C:\\calibrations\\last_successful.toml');
    assert.match(text(details), /^Recording walk Open folder Load in playback Age/);
    assert.match(html(details), /title="C:\\recordings\\walk".*aria-label="Open folder".*aria-label="Load in playback"/s);
    from('', '/data/recordings/jump/jump_camera_calibration.toml');
    assert.match(text(details), /^Recording jump Open folder/, 'an older file lies in the folder of its recording');
});
