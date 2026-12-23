import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FrameCadence} from './frame-cadence';
import {FramerateStore} from './framerate-store';

test('30 delivered frames remain 30 FPS despite duplicate callbacks and skipped capture IDs', () => {
    const cadence = new FrameCadence();
    for (let index = 0; index <= 30; index++) {
        cadence.record(index * 2, index * 1000 / 30);
        cadence.record(index * 2, index * 1000 / 30 + 16);
    }
    assert.ok(Math.abs(cadence.getFps(1000)! - 30) < 1e-8);
    assert.equal(cadence.getFps(2100), 0);
});

test('a short decode interval does not turn a 30 FPS stream into a 60 FPS counter', () => {
    const cadence = new FrameCadence();
    for (let index = 0; index <= 30; index++) {
        cadence.record(index, index * 1000 / 30 + (index % 2 ? 1000 / 60 : 0));
    }
    assert.ok(Math.abs(cadence.getFps(1000)! - 30) < 1e-8);
});

test('frontend statistics measure decoded groups locally and reset on disconnect', () => {
    const store = new FramerateStore();
    for (let index = 0; index <= 30; index++) {
        store.recordFrontendFrame(index * 4, index * 1000 / 15);
        store.recordFrontendFrame(index * 4, index * 1000 / 15 + 1);
    }
    const snap = store.getSnapshot();
    const current = snap.currentFrontendFramerate!;
    assert.ok(Math.abs(current.mean_frames_per_second - 15) < 1e-8);
    assert.ok(snap.aggregateFrontendFramerate!.calculation_window_size >= 4);
    store.clear();
    assert.equal(store.getSnapshot().currentFrontendFramerate, null);
    store.recordFrontendFrame(0, 3000);
    store.recordFrontendFrame(1, 3100);
    assert.equal(store.getSnapshot().currentFrontendFramerate?.mean_frames_per_second, 10);
});

test('frontend statistics do not spike above stream rate on rAF or decode-worker jitter', () => {
    const store = new FramerateStore();
    // 16.5 fps stream (~60.6ms/frame) with alternating async decode jitter:
    // odd frames finish 26ms late, even frames finish 26ms early (~8.6ms gap!)
    const periodMs = 1000 / 16.5;
    for (let index = 0; index <= 66; index++) {
        const jitter = index % 2 === 1 ? 26 : 0;
        store.recordFrontendFrame(index, index * periodMs + jitter);
    }
    const agg = store.getSnapshot().aggregateFrontendFramerate!;
    const maxFps = 1000 / agg.frame_duration_min;
    assert.ok(Math.abs(agg.mean_frames_per_second - 16.5) < 0.5, `expected ~16.5 fps, got ${agg.mean_frames_per_second}`);
    assert.ok(maxFps < 20, `expected jitter-smoothed max FPS < 20, got ${maxFps}`);
});
