import assert from 'node:assert/strict';
import {test} from 'node:test';
import {computeOptimalTiling, computeTilingForShapes, type Tiling} from './gridTiling';

const L = 16 / 9, P = 9 / 16;
const MARGIN: [number, number] = [4, 4];
const SPACES = [[570, 630], [900, 900], [1500, 900], [930, 870], [950, 370], [300, 800]];
const size = ({cols, rows}: Tiling, aspects: number[], width: number, height: number) => aspects.reduce((sum, aspect) =>
    sum + Math.min((width - 4 * (cols - 1)) / cols, (height - 4 * (rows - 1)) / rows * aspect) / Math.sqrt(aspect), 0);

test('every mix of up to 9 videos fits in full-width columns and is never shown noticeably smaller than before', () => {
    for (const [width, height] of SPACES) for (let count = 1; count <= 9; count++) for (let mix = 0; mix < 2 ** count; mix++) {
        const aspects = Array.from({length: count}, (_, index) => mix >> index & 1 ? P : L);
        const tiling = computeTilingForShapes(aspects, width, height, MARGIN);
        const usual = computeOptimalTiling(count, width, height, MARGIN);
        assert.ok(tiling.cols * tiling.rows >= count && 12 % tiling.cols === 0);
        assert.ok(size(tiling, aspects, width, height) >= size(usual, aspects, width, height) * 0.95);
    }
});

test('portrait videos go side by side and landscape videos on top of each other', () => {
    for (const [width, height] of [[570, 630], [570, 660], [930, 870]]) {
        assert.equal(computeTilingForShapes([P, P, P], width, height, MARGIN).cols, 3);
        assert.equal(computeTilingForShapes([L, L, L], width, height, MARGIN).cols, 1);
    }
});

test('nothing and tiny spaces do not break', () => {
    assert.deepEqual(computeTilingForShapes([], 800, 600, MARGIN), {cols: 1, rows: 1});
    for (const [width, height] of [[0, 0], [40, 30]]) assert.ok(computeTilingForShapes([L, P, P], width, height, MARGIN).cols >= 1);
});
