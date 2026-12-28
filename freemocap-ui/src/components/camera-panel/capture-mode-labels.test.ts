import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {CaptureMode} from '@/store/slices/cameras/cameras-types';
import {framerateLabel, resolutionChoices} from './capture-mode-labels';

// MJPEG modes reported by the attached ELP AR0234 global-shutter cameras.
const RATES = [10, 15, 20, 25, 30, 50, 60, 90, 100, 120];
const ELP_MODES: CaptureMode[] = [
    {width: 1920, height: 1200, framerates: RATES},
    {width: 1920, height: 1080, framerates: RATES},
    {width: 1600, height: 1200, framerates: RATES},
    {width: 1280, height: 960, framerates: RATES},
    {width: 1280, height: 720, framerates: [...RATES, 180, 200]},
    {width: 640, height: 480, framerates: [...RATES, 180, 200]},
    {width: 512, height: 512, framerates: RATES},
];

test('a camera offers the resolutions it reports, each under a label of its own', () => {
    const labels = resolutionChoices(ELP_MODES).map(({label}) => label);
    assert.deepEqual(labels, ['1920×1200', '1920×1080', '1600×1200', '1280×960', '1280×720', '640×480', '512×512']);
});

test('one that reports nothing offers the common ones', () => {
    assert.deepEqual(resolutionChoices([]).map(({label}) => label), ['640×480', '1280×720', '1920×1080']);
});

test('a frame rate is shown without the noise that cameras report', () => {
    assert.equal(framerateLabel(30.00003), '30 fps');
    assert.equal(framerateLabel(29.97), '29.97 fps');
    assert.equal(framerateLabel(-1), 'Camera default');
});
