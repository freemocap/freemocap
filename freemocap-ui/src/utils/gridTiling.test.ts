import assert from 'node:assert/strict';
import {test} from 'node:test';
import {buildLayout, computeOptimalTiling, computeTilingForShapes, gridUnitsFor, marginThatFits, tilingFromColumns, type Tiling} from './gridTiling';

const L = 16 / 9, P = 9 / 16;
const MARGIN: [number, number] = [4, 4];
const SPACES = [[570, 630], [900, 900], [1500, 900], [930, 870], [950, 370], [300, 800]];
const size = ({cols, rows}: Tiling, aspects: number[], width: number, height: number) => aspects.reduce((sum, aspect) =>
    sum + Math.min((width - 4 * (cols - 1)) / cols, (height - 4 * (rows - 1)) / rows * aspect) / Math.sqrt(aspect), 0);

test('every mix of up to 9 videos is never shown noticeably smaller than before', () => {
    for (const [width, height] of SPACES) for (let count = 1; count <= 9; count++) for (let mix = 0; mix < 2 ** count; mix++) {
        const aspects = Array.from({length: count}, (_, index) => mix >> index & 1 ? P : L);
        const tiling = computeTilingForShapes(aspects, width, height, MARGIN);
        const usual = computeOptimalTiling(count, width, height, MARGIN);
        assert.ok(tiling.cols * tiling.rows >= count);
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

/** Every tile is visible, inside the space, on its own spot and in order, and the rows are full width. */
function checkFits(tiling: Tiling, count: number, width: number, height: number): void {
    const label = `${count} videos, ${tiling.cols} columns, ${width}x${height}`;
    const units = gridUnitsFor(tiling.cols), [marginX, marginY] = marginThatFits(tiling, width, height, MARGIN);
    const rowHeight = (height - marginY * (tiling.rows - 1)) / tiling.rows, unit = (width - marginX * (units - 1)) / units;
    const layout = buildLayout(Array.from({length: count}, (_, index) => String(index)), tiling, units);
    assert.ok(rowHeight > 0 && unit > 0, label);
    assert.ok(tiling.rows * rowHeight + marginY * (tiling.rows - 1) <= height + 0.01, label);
    assert.equal(layout[0].w * tiling.cols, units, label);
    assert.equal(new Set(layout.map(({x, y}) => `${x},${y}`)).size, count, label);
    layout.forEach((tile, index) => {
        assert.ok(tile.w >= 1 && tile.x + tile.w <= units && tile.y < tiling.rows, label);
        const next = layout[index + 1];
        if (next) assert.ok(next.y > tile.y || (next.y === tile.y && next.x > tile.x), label);
    });
}

test('more than twelve videos go in a square grid, whatever their shape', () => {
    for (const [count, cols, rows] of [[13, 4, 4], [16, 4, 4], [17, 5, 4], [25, 5, 5], [100, 10, 10]]) for (const shape of [P, L]) {
        assert.deepEqual(computeTilingForShapes(Array(count).fill(shape), 930, 870, MARGIN), {cols, rows});
    }
});

test('1 to 200 videos always fit, automatically and with any number of columns', () => {
    for (const [width, height] of [...SPACES, [570, 300], [120, 90]]) for (let count = 1; count <= 200; count++) {
        for (const shape of [() => P, () => L, (index: number) => index % 3 ? P : L]) {
            checkFits(computeTilingForShapes(Array.from({length: count}, (_, index) => shape(index)), width, height, MARGIN), count, width, height);
        }
        for (const columns of [1, 2, 5, 7, 12, 13, 50, 100, 200, 999]) checkFits(tilingFromColumns(count, columns), count, width, height);
    }
});
