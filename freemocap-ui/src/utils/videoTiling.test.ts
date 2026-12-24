import assert from 'node:assert/strict';
import {test} from 'node:test';
import {arrangeVideos, fitOriginalGrid, makeRoomForResizedTile, type Box} from './videoTiling';

const LANDSCAPE = 16 / 9, PORTRAIT = 9 / 16;
const SPACES = [[570, 630], [900, 900], [1500, 900], [955, 630], [950, 370], [300, 800]];
const FRAME = 4, GAP = 4;
const picture = (box: Box) => (box.w - FRAME) * (box.h - FRAME);
const total = (boxes: Box[]) => boxes.reduce((sum, box) => sum + picture(box), 0);
const mixes = (count: number) => Array.from({length: 2 ** count}, (_, mix) =>
    Array.from({length: count}, (_, index) => mix >> index & 1 ? PORTRAIT : LANDSCAPE));

function check(aspects: number[], width: number, height: number, columns: number | null = null): Box[] {
    const input = {aspects, width, height, gap: GAP, frame: FRAME, columns};
    const {boxes} = arrangeVideos(input);
    const label = `${aspects.map(aspect => aspect > 1 ? 'L' : 'P').join('')} in ${width}x${height}`;
    assert.equal(boxes.length, aspects.length, label);
    const original = fitOriginalGrid(input);
    boxes.forEach((box, index) => {
        assert.ok(Math.abs((box.w - FRAME) / (box.h - FRAME) / aspects[index] - 1) < 1e-6, `${label}: picture ${index} changed shape`);
        assert.ok(box.x > -0.01 && box.y > -0.01 && box.x + box.w < width + 0.01 && box.y + box.h < height + 0.01, `${label}: ${index} out of view`);
        assert.ok(picture(box) >= picture(original[index]) * 0.995, `${label}: picture ${index} is smaller than in the original grid`);
        for (const other of boxes.slice(index + 1)) {
            const apart = Math.max(other.x - box.x - box.w, box.x - other.x - other.w, other.y - box.y - box.h, box.y - other.y - other.h);
            assert.ok(apart > GAP - 0.01, `${label}: ${index} touches another video`);
        }
    });
    return boxes;
}

test('every mix of up to 8 portrait and landscape videos fits, keeps its shape and never gets smaller', () => {
    for (const [width, height] of SPACES) for (let count = 1; count <= 8; count++) for (const aspects of mixes(count)) check(aspects, width, height);
});

test('other shapes, many videos and a fixed number of columns fit too', () => {
    for (const [width, height] of SPACES) {
        check([4 / 3, 1, 3 / 4, 21 / 9, 9 / 21], width, height);
        for (const count of [9, 12, 13, 24]) check(Array.from({length: count}, (_, index) => index % 3 ? PORTRAIT : LANDSCAPE), width, height);
        for (let columns = 1; columns <= 6; columns++) for (const aspects of mixes(5)) check(aspects, width, height, columns);
    }
});

test('three portrait videos fill most of the default streaming space', () => {
    const original = fitOriginalGrid({aspects: [PORTRAIT, PORTRAIT, PORTRAIT], width: 570, height: 630, gap: GAP, frame: FRAME, columns: null});
    assert.ok(total(original) / (570 * 630) < 0.25);
    assert.ok(total(check([PORTRAIT, PORTRAIT, PORTRAIT], 570, 630)) / (570 * 630) > 0.85);
});

test('keeps the arrangement on screen while the window changes slightly', () => {
    let key: string | undefined, changes = 0;
    for (let step = 0; step < 200; step++) {
        const width = 760 + (step % 2 ? 3 : -3);
        const next = arrangeVideos({aspects: [LANDSCAPE, PORTRAIT, PORTRAIT, LANDSCAPE], width, height: 630, gap: GAP, frame: FRAME, columns: null, previousKey: key});
        if (key && key !== next.key) changes++;
        key = next.key;
    }
    assert.ok(changes <= 1, `${changes} changes`);
});

test('nothing, no space and tiny spaces do not break', () => {
    assert.deepEqual(arrangeVideos({aspects: [], width: 800, height: 600, gap: GAP, frame: FRAME, columns: null}).boxes, []);
    for (const [width, height] of [[1, 1], [40, 30], [90, 700]]) {
        const {boxes} = arrangeVideos({aspects: [LANDSCAPE, PORTRAIT, PORTRAIT], width, height, gap: GAP, frame: FRAME, columns: null});
        assert.ok(boxes.every(box => Object.values(box).every(Number.isFinite) && box.w > 0 && box.h > 0));
    }
});

test('a tile enlarged by hand pushes the others aside and all stay in view', () => {
    const tiles = [{x: 0, y: 0, w: 600, h: 400}, {x: 404, y: 0, w: 396, h: 300}, {x: 0, y: 304, w: 400, h: 296}];
    const result = makeRoomForResizedTile(tiles, 0, 800, 600, GAP);
    result.forEach((box, index) => {
        assert.ok(box.x + box.w <= 800.01 && box.y + box.h <= 600.01);
        for (const other of result.slice(index + 1)) {
            assert.ok(box.x + box.w <= other.x || other.x + other.w <= box.x || box.y + box.h <= other.y || other.y + other.h <= box.y);
        }
    });
});

test('offers other arrangements, and keeps the chosen one while the window changes', () => {
    const input = {aspects: [PORTRAIT, PORTRAIT, PORTRAIT], width: 930, height: 870, gap: GAP, frame: FRAME, columns: null};
    const automatic = arrangeVideos(input);
    assert.equal(automatic.key, automatic.alternatives[0]);
    assert.ok(automatic.alternatives.length > 1);
    const chosenKey = automatic.alternatives[1];
    assert.ok(total(arrangeVideos({...input, chosenKey}).boxes) > total(automatic.boxes) * 1.2);
    for (const width of [700, 800, 1200]) assert.equal(arrangeVideos({...input, width, chosenKey}).key, chosenKey);
    assert.notEqual(arrangeVideos({...input, aspects: [LANDSCAPE], chosenKey}).key, chosenKey);
});
