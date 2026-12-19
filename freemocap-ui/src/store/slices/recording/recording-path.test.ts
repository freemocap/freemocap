import test from 'node:test';
import assert from 'node:assert/strict';
import {computeRecordingPath} from './computeRecordingPath';
import type {RecordingConfig} from './recording-types';

const baseConfig: RecordingConfig = {
    useDelayStart: false,
    delaySeconds: 3,
    useTimestamp: false,
    useIncrement: true,
    currentIncrement: 1,
    baseName: 'trial',
    recordingTag: '',
    createSubfolder: false,
    customSubfolderName: '',
    micDeviceIndex: -1,
    autoProcess: true,
};

test('computeRecordingPath appends zero-padded increment when useIncrement is enabled', () => {
    const first = computeRecordingPath('/recordings', baseConfig, '2026-12-19_12-00-00');
    assert.equal(first.recordingName, 'trial_001');
    assert.equal(first.fullRecordingPath, '/recordings');

    const second = computeRecordingPath('/recordings', {...baseConfig, currentIncrement: 12, recordingTag: 'walk'}, '2026-12-19_12-00-00');
    assert.equal(second.recordingName, 'trial_012_walk');
});

test('computeRecordingPath uses provided timestamp for both name and default subfolder', () => {
    const result = computeRecordingPath(
        '/recordings',
        {...baseConfig, useTimestamp: true, useIncrement: false, createSubfolder: true},
        '2026-12-19_12-00-00_GMT-5',
    );
    assert.equal(result.recordingName, '2026-12-19_12-00-00_GMT-5');
    assert.equal(result.subfolderName, '2026-12-19_12-00-00_GMT-5');
    assert.equal(result.fullRecordingPath, '/recordings/2026-12-19_12-00-00_GMT-5');
});
