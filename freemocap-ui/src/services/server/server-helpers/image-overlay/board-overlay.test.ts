import assert from 'node:assert/strict';
import {test} from 'node:test';
import {OverlayLayer, type OverlayFrame} from '../../transport/frame-types';
import type {CornerTrace} from '../../transport/message-contract';
import {appendOverlay, type SkeletonObservation} from './skeleton-types';
import {BoardOverlayRenderer} from './board-overlay-renderer';

interface Call {canvas: number; name: string; args: any[]}

/** Canvases that note what is drawn on them. The first one belongs to the renderer, later ones to its traces. */
async function withCanvases(run: (calls: Call[]) => Promise<void>): Promise<void> {
    const calls: Call[] = []; let canvases = 0;
    const replaced = {
        OffscreenCanvas: class {
            readonly id = canvases++;
            constructor(public width: number, public height: number) {}
            getContext() {
                return new Proxy({} as Record<string, unknown>, {
                    get: (target, name: string) => name in target ? target[name] : (...args: any[]) => calls.push({canvas: this.id, name, args}),
                });
            }
            transferToImageBitmap() { return {width: this.width, height: this.height, close() {}}; }
        },
        ImageData: class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} },
    };
    const previous = Object.keys(replaced).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    for (const [name, value] of Object.entries(replaced)) Object.defineProperty(globalThis, name, {configurable: true, value});
    try { await run(calls); }
    finally {
        for (const [name, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name);
        }
    }
}

const source = (width: number, height: number) => ({width, height, close() {}}) as ImageBitmap;
// 5 columns, 3 rows, one bit per cell without padding at the end of a row: cells (0,0), (3,1) and (4,2).
const trace: CornerTrace = {cell_px: 4, columns: 5, rows: 3, bits: new Uint8Array([0b10000000, 0b10000010])};

function observation(): SkeletonObservation {
    const value: SkeletonObservation = {camera_id: 'a', frame_number: 1, image_width: 20, image_height: 12,
        pointLayers: [], landmarkLayers: [], boxLayers: []};
    const points = (layer: OverlayLayer, names: string[], rows: number[][]): OverlayFrame => ({cameraId: 'a', frameNumber: 1, layer, names,
        columns: ['x', 'y', 'visibility'], data: Float32Array.from(rows.flat())});
    appendOverlay(value, points(OverlayLayer.DETECTIONS, ['CharucoCorner-0', 'CharucoCorner-1', 'ArucoMarkerCorner-0-0'],
        [[2, 4, 1], [NaN, NaN, 0], [6, 6, 1]]));
    appendOverlay(value, points(OverlayLayer.DETECTIONS, ['left_wrist'], [[8, 8, 1]]));
    appendOverlay(value, points(OverlayLayer.REPROJECTIONS, ['CharucoCorner-0'], [[3, 3, 1]]));
    return value;
}

test('the calibration view draws the trace under the corners of the board, and nothing else', () => withCanvases(async calls => {
    const renderer = new BoardOverlayRenderer();
    renderer.setTrace(trace);
    const picture = calls.find(call => call.name === 'putImageData')!.args[0] as {data: Uint8ClampedArray; width: number; height: number};
    assert.deepEqual([picture.width, picture.height], [5, 3]);
    const drawn = Array.from({length: 15}, (_, cell) => picture.data[cell * 4 + 3] > 0 ? [cell % 5, Math.floor(cell / 5)] : null).filter(Boolean);
    assert.deepEqual(drawn, [[0, 0], [3, 1], [4, 2]]);

    // Shown at half size, on a screen with 1.5 pixels per CSS pixel.
    renderer.setPixelRatio(1.5);
    await renderer.compositeFrame(source(10, 6), observation());
    const [image, traced] = calls.filter(call => call.name === 'drawImage');
    assert.ok(image && traced, 'the trace lies on the image');
    assert.deepEqual(traced.args.slice(1), [0, 0, 10, 6], 'cells of 4 px at half size');
    const arcs = calls.filter(call => call.name === 'arc');
    assert.deepEqual(arcs.map(call => call.args.slice(0, 2)), [[1, 2]], 'only corners that were seen, no markers, no body');
    assert.ok(arcs[0].args[2] > 3 && arcs[0].args[2] < 4, 'a dot of the same size on every screen');
    assert.ok(!calls.some(call => ['fillText', 'strokeText', 'strokeRect'].includes(call.name)));
}));

test('a camera without detections or without a trace still shows its image', () => withCanvases(async calls => {
    const renderer = new BoardOverlayRenderer();
    renderer.setTrace(trace);
    renderer.setTrace(null);
    await renderer.compositeFrame(source(10, 6), null);
    assert.equal(calls.filter(call => call.name === 'drawImage').length, 1);
}));
