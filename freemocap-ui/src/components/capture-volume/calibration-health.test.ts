import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {CalibratedCamera, CalibrationCheck, CameraNudge} from '@/services/server/transport/message-contract';
import type {LoadedCalibration} from '@/store/slices/calibration/calibration-types';
import {ageText, calibratedAt, calibrationHealth, CalibrationHealth, nextStep, NextStep, nudgeText, uncoveredCameras} from './calibration-health';

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, NOW = Date.UTC(2026, 11, 26, 18);
const camera = (id: string, index: number) => ({id, index}) as LoadedCalibration['cameras'][number];
const calibration = (ageMs: number, ids = ['a', 'b', 'c']): LoadedCalibration => ({
    path: 'calibration.toml', mtimeMs: NOW, cameras: ids.map(camera),
    metadata: {recording_info: {recording_start_timestamp: {unix_timestamp_utc: (NOW - ageMs) / 1000}}} as LoadedCalibration['metadata'],
});
const connected = (...ids: string[]) => ids.map(id => ({id, index: 'abcdef'.indexOf(id)}));
const check = (extra: Partial<CalibrationCheck> = {}): CalibrationCheck =>
    ({reprojection_error_px: 3, is_high: false, checked_camera_ids: ['a', 'b', 'c'], nudges: [], ...extra});
const health = (extra: Partial<Parameters<typeof calibrationHealth>[0]> = {}) => calibrationHealth(
    {calibration: calibration(HOUR), isKnown: true, connected: connected('a', 'b', 'c'), live: [], check: null, now: NOW, ...extra});

test('without a calibration there is nothing to judge', () => {
    assert.equal(health({calibration: null}), CalibrationHealth.None);
    assert.equal(health({calibration: null, isKnown: false}), CalibrationHealth.Unknown, 'the server has not said yet what it uses');
});

test('a calibration is old after two days, whether cameras are connected or not', () => {
    assert.equal(health(), CalibrationHealth.Good);
    assert.equal(health({calibration: calibration(2 * DAY - HOUR)}), CalibrationHealth.Good);
    assert.equal(health({calibration: calibration(2 * DAY + HOUR)}), CalibrationHealth.Old);
    assert.equal(health({calibration: calibration(12 * DAY), connected: []}), CalibrationHealth.Old);
});

test('an old calibration that was measured to fit all cameras is a good one', () => {
    const old = {calibration: calibration(12 * DAY)};
    assert.equal(health({...old, check: check()}), CalibrationHealth.Good);
    assert.equal(health({...old, check: check({checked_camera_ids: ['a', 'b']})}), CalibrationHealth.Old, 'camera c was not in view yet');
});

test('a high error counts more than any age', () => {
    const high = check({is_high: true, checked_camera_ids: []});
    assert.equal(health({check: high}), CalibrationHealth.HighError);
    assert.equal(health({calibration: calibration(12 * DAY), check: high}), CalibrationHealth.HighError);
});

test('a camera the calibration does not cover is found by its ID, or by what the server says', () => {
    const live = (id: string, match_kind: CalibratedCamera['match_kind']) => ({id, match_kind}) as CalibratedCamera;
    assert.deepEqual(uncoveredCameras(calibration(0), connected('a', 'd'), []), connected('d'));
    assert.equal(health({connected: connected('a', 'b', 'd')}), CalibrationHealth.Unmatched);
    // The server gives up on all cameras when one is missing. Only that one is news.
    assert.deepEqual(uncoveredCameras(calibration(0), connected('a', 'd'), [live('a', 'unmatched'), live('d', 'unmatched')]), connected('d'));
    const usb = [{id: 'usb1', index: 1}, {id: 'usb2', index: 2}];
    assert.deepEqual(uncoveredCameras(calibration(0), usb, [live('usb1', 'geometry'), live('usb2', 'geometry')]), [], 'other IDs, but the same cameras');
    assert.deepEqual(uncoveredCameras(calibration(0), usb, [live('usb1', 'unmatched'), live('usb2', 'unmatched')]), usb);
});

test('without any ID it knows, the server goes by the index, so that is expected before live tracking runs', () => {
    assert.deepEqual(uncoveredCameras(calibration(0), [{id: 'usb1', index: 1}, {id: 'usb2', index: 2}], []), []);
    const beyond = [{id: 'usb1', index: 1}, {id: 'usb2', index: 7}];
    assert.deepEqual(uncoveredCameras(calibration(0), beyond, []), beyond);
});

test('one camera needs no calibration, so none is asked for', () => {
    assert.equal(health({connected: connected('d')}), CalibrationHealth.Good);
    assert.equal(health({calibration: null, connected: connected('d')}), CalibrationHealth.None);
});

test('one step comes next: connect, then calibrate, then record', () => {
    assert.equal(nextStep(0, CalibrationHealth.None), NextStep.Connect);
    assert.equal(nextStep(0, CalibrationHealth.Good), NextStep.Connect);
    for (const poor of [CalibrationHealth.None, CalibrationHealth.Unmatched, CalibrationHealth.HighError, CalibrationHealth.Old])
        assert.equal(nextStep(3, poor), NextStep.Calibrate, poor);
    assert.equal(nextStep(3, CalibrationHealth.Good), NextStep.Record);
    assert.equal(nextStep(1, CalibrationHealth.None), NextStep.Record);
    assert.equal(nextStep(3, CalibrationHealth.Unknown), NextStep.Record, 'nothing jumps while the calibration loads');
});

test('the time of the recording counts, not that of the file, which changes with its ground plane', () => {
    assert.equal(calibratedAt(calibration(3 * DAY)), NOW - 3 * DAY);
    const older = {...calibration(0), mtimeMs: NOW - DAY, metadata: {recording_info: null} as LoadedCalibration['metadata']};
    assert.equal(calibratedAt(older), NOW - DAY);
});

test('an age reads like people say it', () => {
    assert.deepEqual([0, 59_000, MINUTE, 90 * MINUTE, 23.9 * HOUR, DAY, 4.6 * DAY, 13 * DAY, 20 * DAY, 70 * DAY, 800 * DAY].map(ageText),
        ['Less than a minute', 'Less than a minute', '1 minute', '1 hour', '23 hours', '1 day', '4 days', '13 days', '2 weeks', '2 months', '2 years']);
});

test('a nudge names what is worth turning, the larger turn first', () => {
    const nudge = (right: number, up: number, clockwise = 0): CameraNudge =>
        ({camera_id: 'a', right_degrees: right, up_degrees: up, clockwise_degrees: clockwise, reprojection_error_px: 2});
    assert.equal(nudgeText(nudge(1.23, .1)), '1.2° right');
    assert.equal(nudgeText(nudge(-.42, 1.5)), '1.5° up and 0.4° left');
    assert.equal(nudgeText(nudge(.3, -.9, 2)), '2.0° clockwise, 0.9° down and 0.3° right');
    assert.equal(nudgeText(nudge(0, 0, -1)), '1.0° counterclockwise');
});
