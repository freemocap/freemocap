import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resized, type ResizeHandle} from './panel-resize';

const WINDOW_HEIGHT = 1000;
const start = {left: 1500, bottom: 24, width: 360, height: 420};
/** Where its four edges are, measured from the top left corner of the window. */
const edges = ({left, bottom, width, height}: typeof start) =>
    ({n: WINDOW_HEIGHT - bottom - height, s: WINDOW_HEIGHT - bottom, w: left, e: left + width});

test('the edge that is dragged follows the mouse, and the opposite one stays where it is', () => {
    const [dx, dy] = [-30, -20], before = edges(start);
    for (const handle of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as ResizeHandle[]) {
        const expected = {...before};
        for (const edge of handle as Iterable<keyof typeof before>) expected[edge] += edge === 'n' || edge === 's' ? dy : dx;
        assert.deepEqual(edges(resized(handle, start, dx, dy)), expected, handle);
    }
});

test('it keeps a size that can be read, and its lower edge in the window', () => {
    assert.deepEqual(resized('nw', start, 900, 900), {left: 1620, bottom: 24, width: 240, height: 100});
    assert.deepEqual(resized('se', start, -900, -900), {left: 1500, bottom: 344, width: 240, height: 100});
    assert.deepEqual(resized('s', start, 0, 900), {left: 1500, bottom: 0, width: 360, height: 444});
});
