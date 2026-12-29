import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {RecordingListEntry} from './recording-status-thunks';

const stored: Record<string, string> = {'freemocap:recentRecordings': JSON.stringify([{name: 'from-last-time', path: '/r/from-last-time', videoCount: 3, durationSeconds: 9}])};
Object.assign(globalThis, {localStorage: {getItem: (key: string) => stored[key] ?? null, setItem: (key: string, value: string) => { stored[key] = value; }, removeItem: () => undefined}});

const entry = (name: string, created_timestamp: string | null, extra: Partial<RecordingListEntry> = {}): RecordingListEntry => ({name, path: `C:\\r\\${name}`, video_count: 4, total_size_bytes: 1,
    created_timestamp, total_frames: 1090, duration_seconds: 36.3, fps: 30, status: null, layout_validation: null,
    status_summary: {blender_export_ready: false, has_blend_file: false, has_annotated_videos: false, has_calibration_toml: false, stages_complete: 0, stages_total: 4}, ...extra});

const NOON = new Date(2026, 11, 29, 12, 0);

test('the five that were recorded or worked on last, newest first', async () => {
    const {recentRecordings} = await import('./recent-recordings');
    const days = ['2026-12-01', '2026-12-28', '2026-11-30', '2026-12-29', '2026-12-02', '2026-12-03'];
    const recent = recentRecordings([entry('undated', null), ...days.map(day => entry(day, `${day}T10:00:00`))]);
    assert.deepEqual(recent.map(({name}) => name), ['2026-12-29', '2026-12-28', '2026-12-03', '2026-12-02', '2026-12-01']);
    assert.deepEqual(recent[0], {name: '2026-12-29', path: 'C:\\r\\2026-12-29', videoCount: 4, durationSeconds: 36.3, layoutPreset: undefined});
});

test('a recording that is named by its time says when that was, in words where it is close', async () => {
    const {recordingLabel} = await import('./recent-recordings');
    for (const [name, expected] of [
        ['2026-12-29_10-41-47_GMT-5', 'Today 10:41'],
        ['2026-12-28_23-59-59_GMT-5_calibration', 'Yesterday 23:59 calibration'],
        ['2026-12-27_00-00-01_GMT+530', 'Dec 27 00:00'],
        ['2026-12-18T16_28_12_gmt-5_imported', 'Dec 18 16:28 imported'],
        ['2025-11-02_09-05-00_GMT-4_jump_trial_2', 'Nov 2, 2025 09:05 jump_trial_2'],
        ['freemocap_sample_data', 'freemocap_sample_data'],
        ['walk_2026-12-28_10-25-48', 'walk_2026-12-28_10-25-48'],
    ]) assert.equal(recordingLabel(name, NOON, 'en'), expected);
    assert.equal(recordingLabel('2026-12-28_10-25-48_GMT-5', NOON, 'de'), 'Gestern 10:25');
});

test('a length reads like a clock, and one that is not known is left out', async () => {
    const {durationLabel} = await import('./recent-recordings');
    assert.deepEqual([36.3, 72, 0.4, 3725, null].map(durationLabel), ['0:36', '1:12', '0:00', '1:02:05', '']);
});

test('the ones from last time are there until the server has listed them, and the list is remembered for next time', async () => {
    const {store} = await import('@/store');
    const {fetchAllRecordings} = await import('./recording-status-thunks');
    const recent = () => store.getState().recordingStatus.recent.map(({name}) => name);
    assert.deepEqual(recent(), ['from-last-time']);
    store.dispatch(fetchAllRecordings.pending('list', undefined));
    store.dispatch(fetchAllRecordings.rejected(new Error('not there yet'), 'list', undefined));
    assert.deepEqual(recent(), ['from-last-time']);
    store.dispatch(fetchAllRecordings.fulfilled({recordings: [entry('a', '2026-12-28T10:00:00'), entry('b', '2026-12-29T10:00:00')], fetchedAt: 1, recordingParentDirectory: '/r'}, 'list', undefined));
    assert.deepEqual(recent(), ['b', 'a']);
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.deepEqual(JSON.parse(stored['freemocap:recentRecordings']).map(({name}: {name: string}) => name), ['b', 'a']);
});
