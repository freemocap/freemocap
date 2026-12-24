import {computeOptimalTiling, tilingFromColumns} from './gridTiling';

/** Arranges pictures of any shape so that they fill the space, without cropping or stretching them. */

export interface Box {x: number; y: number; w: number; h: number}

export interface VideoTilingInput {
    /** Width / height of each picture, in display order. */
    aspects: number[];
    width: number;
    height: number;
    gap: number;
    /** Width and height each tile adds around its picture, such as a border. */
    frame: number;
    /** null chooses the arrangement automatically; a number puts that many videos in each row. */
    columns: number | null;
    /** Key of the arrangement on screen, kept unless another one is clearly better. */
    previousKey?: string;
    /** Key of an arrangement picked by the user, used for as long as it is possible. */
    chosenKey?: string;
}

interface Arrangement {key: string; boxes: Box[]}
export interface VideoTiling extends Arrangement {
    /** Keys of clearly different arrangements, starting with the automatic one. */
    alternatives: string[];
}

/** A picture (its index), or two blocks side by side or stacked. */
type Block = number | {stacked: boolean; first: Block; second: Block};
/** `balance` is the sum of the square roots of each picture's share of the block: high when none is tiny. */
interface Shape {aspect: number; balance: number; block: Block}
/** Tile sizes are linear in the block's height once gaps and frames are counted: width = slope * height + offset. */
interface Line {slope: number; offset: number}

/** Beyond this many videos only rows are considered, to keep window resizing smooth. */
const MAX_BLOCK_SEARCH = 12;
const SWITCH_THRESHOLD = 1.03;
/** No picture may cover more than this many times the area of another. */
const MAX_SIZE_DIFFERENCE = 6;
const MAX_ALTERNATIVES = 5;

function combine(first: Shape, second: Shape, stacked: boolean): Omit<Shape, 'block'> {
    const aspect = stacked ? 1 / (1 / first.aspect + 1 / second.aspect) : first.aspect + second.aspect;
    const share = stacked ? aspect / first.aspect : first.aspect / aspect;
    return {aspect, balance: Math.sqrt(share) * first.balance + Math.sqrt(1 - share) * second.balance};
}

/** The best-balanced block of every overall shape, keeping the videos in order. */
function searchBlocks(aspects: number[]): Shape[] {
    const step = aspects.length > 7 ? 0.08 : 0.03;
    const shapes: Shape[][][] = aspects.map((aspect, index) => {
        const row: Shape[][] = [];
        row[index] = [{aspect, balance: 1, block: index}];
        return row;
    });
    for (let length = 2; length <= aspects.length; length++) {
        for (let start = 0; start + length <= aspects.length; start++) {
            const best = new Map<number, Shape>();
            const end = start + length - 1;
            for (let split = start; split < end; split++) {
                for (const first of shapes[start][split]) {
                    for (const second of shapes[split + 1][end]) {
                        for (const stacked of [false, true]) {
                            const {aspect, balance} = combine(first, second, stacked);
                            const bucket = Math.round(Math.log(aspect) / step);
                            if (balance > (best.get(bucket)?.balance ?? 0) + 1e-9) {
                                best.set(bucket, {aspect, balance,
                                    block: {stacked, first: first.block, second: second.block}});
                            }
                        }
                    }
                }
            }
            shapes[start][end] = [...best.values()];
        }
    }
    return shapes[0][aspects.length - 1];
}

let lastSearch: {key: string; blocks: Block[]} | null = null;
function blocksFor(aspects: number[]): Block[] {
    if (aspects.length > MAX_BLOCK_SEARCH) return [];
    const key = aspects.join();
    if (lastSearch?.key !== key) lastSearch = {key, blocks: searchBlocks(aspects).map(shape => shape.block)};
    return lastSearch.blocks;
}

function join(blocks: Block[], stacked: boolean): Block {
    return blocks.reduce((first, second) => ({stacked, first, second}));
}

function rowsOf(count: number, columns: number): number[][] {
    return Array.from({length: Math.ceil(count / columns)}, (_, row) =>
        Array.from({length: Math.min(columns, count - row * columns)}, (_, column) => row * columns + column));
}

function fitBlock(block: Block, {aspects, width, height, gap, frame}: VideoTilingInput): Box[] {
    const line = (node: Block): Line => {
        if (typeof node === 'number') return {slope: aspects[node], offset: frame * (1 - aspects[node])};
        const first = line(node.first), second = line(node.second);
        if (!node.stacked) return {slope: first.slope + second.slope, offset: first.offset + second.offset + gap};
        const slope = 1 / (1 / first.slope + 1 / second.slope);
        return {slope, offset: slope * (first.offset / first.slope + second.offset / second.slope - gap)};
    };
    const whole = line(block);
    const h = Math.min(height, (width - whole.offset) / whole.slope);
    const w = whole.slope * h + whole.offset;
    const boxes: Box[] = [];
    const place = (node: Block, box: Box): void => {
        if (typeof node === 'number') {boxes[node] = box; return;}
        const {x, y, w, h} = box;
        const {slope, offset} = line(node.first);
        if (node.stacked) {
            const top = (w - offset) / slope;
            place(node.first, {x, y, w, h: top});
            place(node.second, {x, y: y + top + gap, w, h: h - top - gap});
        } else {
            const left = slope * h + offset;
            place(node.first, {x, y, w: left, h});
            place(node.second, {x: x + left + gap, y, w: w - left - gap, h});
        }
    };
    place(block, {x: (width - w) / 2, y: (height - h) / 2, w, h});
    return boxes;
}

/**
 * Columns (or rows) sized one by one. Each first gets what its pictures had in the original grid, then the
 * space that is left, so one that is already as large as it can be does not hold the others back.
 */
function fitLanes(lanes: number[][], areColumns: boolean, original: Box[], {aspects, width, height, gap, frame}: VideoTilingInput): Box[] | null {
    const across = areColumns ? width : height, along = areColumns ? height : width;
    // Length of one picture along its lane, for the lane's thickness.
    const length = (index: number, thickness: number): number =>
        (thickness - frame) * (areColumns ? 1 / aspects[index] : aspects[index]) + frame;
    const smallest = lanes.map(lane => Math.max(...lane.map(index => areColumns ? original[index].w : original[index].h)));
    const largest = lanes.map(lane => {
        const slope = lane.reduce((sum, index) => sum + length(index, frame + 1) - frame, 0);
        return frame + (along - gap * (lane.length - 1) - frame * lane.length) / slope;
    });
    const spare = across - gap * (lanes.length - 1) - smallest.reduce((sum, size) => sum + size, 0);
    const growth = largest.map((size, index) => size - smallest[index]);
    const wanted = growth.reduce((sum, size) => sum + size, 0);
    if (spare < -0.5 || growth.some(size => size < -0.5)) return null;
    const share = wanted > 0 ? Math.max(0, Math.min(1, spare / wanted)) : 0;
    const boxes: Box[] = [];
    let start = 0;
    lanes.forEach((lane, laneIndex) => {
        const thickness = Math.min(largest[laneIndex], smallest[laneIndex] + growth[laneIndex] * share);
        const lengths = lane.map(index => length(index, thickness));
        let position = (along - lengths.reduce((sum, size) => sum + size, gap * (lane.length - 1))) / 2;
        lane.forEach((index, place) => {
            boxes[index] = areColumns ? {x: start, y: position, w: thickness, h: lengths[place]}
                : {x: position, y: start, w: lengths[place], h: thickness};
            position += lengths[place] + gap;
        });
        start += thickness + gap;
    });
    const offset = (across - (start - gap)) / 2;
    return boxes.map(box => areColumns ? {...box, x: box.x + offset} : {...box, y: box.y + offset});
}

/** Rows that all have the same height, so every picture of the same shape has the same size. */
function fitEvenRows(columns: number, {aspects, width, height, gap, frame}: VideoTilingInput): Box[] {
    const rows = rowsOf(aspects.length, columns);
    const rowHeight = Math.min((height - gap * (rows.length - 1)) / rows.length, ...rows.map(row => {
        const slope = row.reduce((sum, index) => sum + aspects[index], 0);
        return frame + (width - gap * (row.length - 1) - frame * row.length) / slope;
    }));
    const boxes: Box[] = [];
    rows.forEach((row, rowIndex) => {
        let x = 0;
        for (const index of row) {
            const w = aspects[index] * (rowHeight - frame) + frame;
            boxes[index] = {x, y: rowIndex * (rowHeight + gap), w, h: rowHeight};
            x += w + gap;
        }
    });
    return centre(boxes, width, height);
}

/** The original grid with its picture sizes, without the space it left around the pictures in each cell. */
export function fitOriginalGrid({aspects, width, height, gap, frame, columns}: VideoTilingInput): Box[] {
    const {cols, rows} = columns === null
        ? computeOptimalTiling(aspects.length, width, height, [gap, gap]) : tilingFromColumns(aspects.length, columns);
    const span = Math.max(1, Math.floor(12 / cols));
    const cellWidth = span * (width - 11 * gap) / 12 + (span - 1) * gap;
    const cellHeight = Math.max(30, (height - (rows - 1) * gap) / rows);
    const sizes = aspects.map(aspect => {
        const h = Math.max(1, Math.min(cellHeight, (cellWidth - frame) / aspect + frame));
        return {w: Math.max(1, aspect * (h - frame) + frame), h};
    });
    const columnWidths = Array.from({length: cols}, (_, column) =>
        Math.max(0, ...sizes.filter((_, index) => index % cols === column).map(({w}) => w)));
    const rowHeights = Array.from({length: rows}, (_, row) =>
        Math.max(0, ...sizes.slice(row * cols, (row + 1) * cols).map(({h}) => h)));
    const before = (lengths: number[], count: number): number =>
        lengths.slice(0, count).reduce((sum, length) => sum + length + gap, 0);
    return centre(sizes.map(({w, h}, index) => {
        const column = index % cols, row = Math.floor(index / cols);
        return {
            x: before(columnWidths, column) + (columnWidths[column] - w) / 2,
            y: before(rowHeights, row) + (rowHeights[row] - h) / 2, w, h,
        };
    }), width, height);
}

function centre(boxes: Box[], width: number, height: number): Box[] {
    const dx = (width - Math.max(...boxes.map(box => box.x + box.w))) / 2;
    const dy = (height - Math.max(...boxes.map(box => box.y + box.h))) / 2;
    return boxes.map(box => ({...box, x: box.x + dx, y: box.y + dy}));
}

export function arrangeVideos(input: VideoTilingInput): VideoTiling {
    const {aspects, columns, frame, previousKey, chosenKey} = input;
    const count = aspects.length;
    if (count === 0) return {key: 'empty', boxes: [], alternatives: []};
    const pictureArea = (box: Box): number => Math.max(0, box.w - frame) * Math.max(0, box.h - frame);
    const score = (boxes: Box[]): number => boxes.reduce((sum, box) => sum + Math.sqrt(pictureArea(box)), 0);

    const original: Arrangement = {key: 'grid', boxes: fitOriginalGrid(input)};
    const originalAreas = original.boxes.map(pictureArea);
    const candidates: Arrangement[] = [];
    const addBlock = (block: Block): void => {
        candidates.push({key: JSON.stringify(block), boxes: fitBlock(block, input)});
    };
    const addRows = (perRow: number): void => {
        candidates.push({key: `rows-${perRow}`, boxes: fitEvenRows(perRow, input)});
        const rows = rowsOf(count, perRow);
        addBlock(join(rows.map(row => join(row, false)), true));
        const lanes: [string, number[][], boolean][] = [['rows', rows, false], ['stacks', rows, true]];
        if (count % perRow === 0) {
            // Columns of a full grid. With a short last row they would jumble the order.
            const gridColumns = rows[0].map(column => rows.map(row => row[column]));
            addBlock(join(gridColumns.map(column => join(column, true)), false));
            lanes.push(['columns', gridColumns, true]);
        }
        for (const [name, groups, areColumns] of lanes) {
            const boxes = fitLanes(groups, areColumns, original.boxes, input);
            if (boxes) candidates.push({key: `${name}-${perRow}-own-size`, boxes});
        }
    };
    if (columns === null) {
        blocksFor(aspects).forEach(addBlock);
        for (let perRow = 1; perRow <= count; perRow++) addRows(perRow);
    } else {
        addRows(Math.max(1, Math.min(columns, count)));
    }

    const possible = [original, ...candidates.filter(({boxes}) => {
        const areas = boxes.map(pictureArea);
        return areas.every(area => area > 1) && Math.max(...areas) <= Math.min(...areas) * MAX_SIZE_DIFFERENCE;
    })].map(arrangement => ({...arrangement, score: score(arrangement.boxes), areas: arrangement.boxes.map(pictureArea)}));
    // Automatically, no video may end up smaller than in the original grid (half a percent allows for rounding).
    const allowed = possible.filter(({areas}) => areas.every((area, index) => area >= originalAreas[index] * 0.995));
    let automatic = allowed[0];
    for (const candidate of allowed) if (candidate.score > automatic.score * 1.0001) automatic = candidate;
    const previous = allowed.find(({key}) => key === previousKey);
    if (previous && previous.score * SWITCH_THRESHOLD >= automatic.score) automatic = previous;

    const total = (areas: number[]): number => areas.reduce((sum, area) => sum + area, 0);
    const alternatives = [automatic];
    for (const candidate of [...possible].sort((a, b) => b.score - a.score)) {
        if (alternatives.length === MAX_ALTERNATIVES) break;
        const different = alternatives.every(({areas}) =>
            areas.some((area, index) => Math.abs(Math.log(area / candidate.areas[index])) > 0.1));
        if (different && total(candidate.areas) >= total(automatic.areas) * 0.95) alternatives.push(candidate);
    }
    const {key, boxes} = possible.find(candidate => candidate.key === chosenKey) ?? automatic;
    return {key, boxes, alternatives: alternatives.map(alternative => alternative.key)};
}

/** Moves tiles down out of the way of one that was resized, then shrinks everything until it is all in view. */
export function makeRoomForResizedTile(tiles: Box[], resized: number, width: number, height: number, gap: number): Box[] {
    const settled: Box[] = [tiles[resized]];
    const result = [...tiles];
    tiles.map((_, index) => index).filter(index => index !== resized)
        .sort((a, b) => tiles[a].y - tiles[b].y || tiles[a].x - tiles[b].x)
        .forEach(index => {
            const {x, w, h} = tiles[index];
            let {y} = tiles[index];
            for (;;) {
                const blocker = settled.find(other => x < other.x + other.w && other.x < x + w && y < other.y + other.h && other.y < y + h);
                if (!blocker) break;
                y = blocker.y + blocker.h + gap;
            }
            result[index] = {x, y, w, h};
            settled.push(result[index]);
        });
    const scale = Math.min(1, width / Math.max(...result.map(tile => tile.x + tile.w)), height / Math.max(...result.map(tile => tile.y + tile.h)));
    return result.map(({x, y, w, h}) => ({x: x * scale, y: y * scale, w: w * scale, h: h * scale}));
}
