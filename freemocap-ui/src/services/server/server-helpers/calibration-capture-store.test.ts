import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {CalibrationCapture} from '../transport/message-contract';
import {CalibrationCaptureStore} from './calibration-capture-store';

const capture = (sharedViews: number): CalibrationCapture => ({
    board: {squares_x: 7, squares_y: 5, square_length_mm: 58, seen: true}, cameras: [],
    pairs: [{camera_ids: ['0', '1'], shared_views: sharedViews}],
});
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const shown = (store: CalibrationCaptureStore) => store.getSnapshot()?.pairs[0].shared_views ?? null;

test('thirty frames a second reach the panel about ten times, the last one included', async () => {
    const store = new CalibrationCaptureStore();
    let updates = 0;
    store.subscribe(() => { updates++; });
    for (let frame = 1; frame <= 15; frame++) {
        store.receive(capture(frame));
        await wait(20);
    }
    await wait(150);
    assert.equal(shown(store), 15);
    assert.ok(updates >= 2 && updates <= 6, `${updates} updates in about 0.4 s`);
});

test('what was captured stays on show while it is calibrated, until the next recording', async () => {
    const store = new CalibrationCaptureStore();
    store.receive(capture(12));
    await wait(5);
    store.receive(null);
    await wait(120);
    assert.equal(shown(store), 12);
    store.clear();
    assert.equal(shown(store), null, 'another recording must not start with these numbers');
});
