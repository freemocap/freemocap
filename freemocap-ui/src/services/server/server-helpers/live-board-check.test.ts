import assert from 'node:assert/strict';
import {test} from 'node:test';
import {OverlayLayer, type OverlayFrame} from '../transport/frame-types';
import type {PipelineDiagnostics} from '../transport/message-contract';
import {LiveBoardCheck} from './live-board-check';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const names = [...Array.from({length: 8}, (_, i) => `CharucoCorner-${i}`), 'ArucoMarkerCorner-0-0'];

const overlay = (cameraId: string, corners: number, layer: OverlayLayer = OverlayLayer.DETECTIONS): OverlayFrame => ({
    cameraId, layer, frameNumber: 1, names, columns: ['x', 'y', 'visibility'],
    data: new Float32Array(names.flatMap((_, i) => i < corners || i === 8 ? [i, i, 1] : [NaN, NaN, 0])),
} as unknown as OverlayFrame);

/** One error per corner and camera; the marker corner always has an absurd one. */
const diagnostics = (errors: Record<string, number>): PipelineDiagnostics => ({length_units: 'millimeters', rigid_body: {}, reprojection: [{
    source_ids: Object.keys(errors), point_names: names.map(name => `charuco.${name}`), units: 'pixels',
    columns: ['error', 'observed', 'reconstructed', 'weight'], dtype: 'float32_le',
    data: new Uint8Array(new Float32Array(Object.values(errors).flatMap(error =>
        names.flatMap((_, i) => [i === 8 ? 1000 : error * (i + 1), 1, 1, 1]))).buffer),
}]});

test('a camera sees the board when it finds six corners of it', async () => {
    const check = new LiveBoardCheck();
    check.addOverlay(overlay('a', 6));
    check.addOverlay(overlay('b', 5));
    check.addOverlay(overlay('c', 8, OverlayLayer.REPROJECTIONS));
    await wait(5);
    const {a, b, c} = check.getSnapshot();
    assert.deepEqual([a?.sees, b?.sees, c], [true, false, undefined], 'where the board should be is not where it was seen');
});

test('the error of the loaded calibration is measured on the board corners of the last frames', async () => {
    const check = new LiveBoardCheck();
    check.addDiagnostics(diagnostics({a: .1, b: 1}));
    await wait(5);
    let {a, b} = check.getSnapshot();
    assert.ok(Math.abs(a.medianPx! - .45) < 1e-6 && Math.abs(a.p90Px! - .73) < 1e-6, `${a.medianPx} ${a.p90Px}`);
    assert.ok(Math.abs(b.medianPx! - 4.5) < 1e-6);
    for (let frame = 0; frame < 200; frame++) check.addDiagnostics(diagnostics({a: 1, b: NaN}));
    await wait(120);
    ({a, b} = check.getSnapshot());
    assert.ok(Math.abs(a.medianPx! - 4.5) < 1e-6, 'the first frame has long passed');
    assert.ok(Math.abs(b.medianPx! - 4.5) < 1e-6, 'a camera that no longer sees the board keeps its last measurement');
    check.clearErrors();
    await wait(120);
    assert.equal(check.getSnapshot().a?.medianPx ?? null, null, 'another calibration starts without the errors of the last');
});

test('a frame without a loaded calibration measures nothing', async () => {
    const check = new LiveBoardCheck();
    check.addDiagnostics(undefined);
    check.addOverlay(overlay('a', 8));
    await wait(5);
    assert.deepEqual(check.getSnapshot().a, {sees: true, medianPx: null, p90Px: null});
});
