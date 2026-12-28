import assert from 'node:assert/strict';
import {test} from 'node:test';
import {tilingForImages} from './gridTiling';

const GAP: [number, number] = [4, 4];
const PORTRAIT = 720 / 1280, LANDSCAPE = 1280 / 720;

test('videos of a known shape get the columns that show them largest', () => {
    assert.deepEqual(tilingForImages(3, 710, 800, GAP, PORTRAIT), {cols: 3, rows: 1});
    assert.deepEqual(tilingForImages(3, 710, 800, GAP, LANDSCAPE), {cols: 1, rows: 3});
    assert.deepEqual(tilingForImages(4, 710, 800, GAP, LANDSCAPE), {cols: 2, rows: 2});
    assert.deepEqual(tilingForImages(4, 1600, 300, GAP, LANDSCAPE), {cols: 4, rows: 1});
    assert.deepEqual(tilingForImages(8, 710, 800, GAP, LANDSCAPE), {cols: 2, rows: 4});
    assert.deepEqual(tilingForImages(1, 710, 800, GAP, LANDSCAPE), {cols: 1, rows: 1});
    assert.deepEqual(tilingForImages(0, 710, 800, GAP, LANDSCAPE), {cols: 1, rows: 1});
});
