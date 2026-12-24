import {computeOptimalTiling, tilingFromColumns} from './gridTiling';

/**
 * Arranges pictures of any shape without cropping or stretching them. Two rules come before filling the space:
 * videos always read in order, left to right and then top to bottom, and all are close to the same size.
 */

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

export interface VideoTiling {
    /** Number of videos in each row, such as `1-2`. */
    key: string;
    boxes: Box[];
    /** Keys of the other sensible arrangements, starting with the automatic one. */
    alternatives: string[];
}

/** No picture may cover more than this many times the area of another. */
export const MAX_SIZE_DIFFERENCE = 1.5;
/** With more videos than this, rows differ by one video at most, so that a full screen stays easy to read. */
const MAX_UNEVEN_ROWS = 5;
const SWITCH_THRESHOLD = 1.03;
/** Portrait videos go side by side and landscape ones on top of each other, unless this costs too much size. */
const NATURAL_DIRECTION_BONUS = 1.2;
/** For each video that the longest row has more than the shortest. */
const UNEVEN_ROWS_PENALTY = 0.98;
const MAX_ALTERNATIVES = 5;
/** Other arrangements keep at least this share of the video size, except when there would be none. */
const MIN_ALTERNATIVE_SIZE = 0.6;

/** Every way to divide the videos into rows, longer rows first. */
function rowLengths(count: number): number[][] {
    if (count === 0) return [[]];
    return Array.from({length: count}, (_, index) => count - index)
        .flatMap(first => rowLengths(count - first).map(rest => [first, ...rest]));
}

/** Rows that differ by one video at most, longer rows first. */
function balancedRows(count: number, rows: number): number[] {
    return Array.from({length: rows}, (_, row) => Math.floor(count / rows) + (row < count % rows ? 1 : 0));
}

const sameShape = (aspects: number[]): boolean => Math.max(...aspects) / Math.min(...aspects) < 1.05;

function evenRows(count: number, perRow: number): number[] {
    return Array.from({length: Math.ceil(count / perRow)}, (_, row) => Math.min(perRow, count - row * perRow));
}

/** Gives every picture the same area, then lets some grow into space that would stay empty. */
function fitRows(lengths: number[], {aspects, width, height, gap, frame}: VideoTilingInput): Box[] {
    let next = 0;
    const rows = lengths.map(length => {
        const indexes = Array.from({length}, () => next++);
        return {
            indexes, scale: 1,
            // Size at area 1.
            w: indexes.reduce((sum, index) => sum + Math.sqrt(aspects[index]), 0),
            h: Math.max(...indexes.map(index => 1 / Math.sqrt(aspects[index]))),
            room: width - gap * (length - 1) - frame * length,
        };
    });
    const heightRoom = height - gap * (rows.length - 1) - frame * rows.length;
    const base = Math.max(1, Math.min(...rows.map(row => row.room / row.w), heightRoom / rows.reduce((sum, row) => sum + row.h, 0)));

    // Videos of the same shape stay exactly the same size.
    const largest = sameShape(aspects) ? 1 : Math.sqrt(MAX_SIZE_DIFFERENCE);
    const limits = rows.map(row => Math.max(1, Math.min(largest, row.room / (row.w * base))));
    // Raise all rows together until each reaches its own limit or the height runs out.
    let growing = rows.map((_, index) => index).sort((a, b) => limits[a] - limits[b]);
    let spare = Math.max(0, heightRoom / base - rows.reduce((sum, row) => sum + row.h, 0));
    let level = 1;
    while (growing.length && spare > 0) {
        const rate = growing.reduce((sum, index) => sum + rows[index].h, 0);
        const step = Math.min(limits[growing[0]] - level, spare / rate);
        level += step;
        spare -= step * rate;
        growing.forEach(index => {rows[index].scale = level;});
        growing = growing.filter(index => limits[index] > level + 1e-9);
        if (step <= 0 && spare <= 1e-9) break;
    }

    const boxes: Box[] = [];
    let y = 0;
    for (const row of rows) {
        const size = base * row.scale;
        const rowHeight = size * row.h;
        // Pictures lower than their row may use the width that is left.
        const lower = (index: number): boolean => size / Math.sqrt(aspects[index]) < rowHeight - 1e-6;
        const lowerWidth = row.indexes.filter(lower).reduce((sum, index) => sum + size * Math.sqrt(aspects[index]), 0);
        const smallest = Math.min(...rows.map(other => other.scale));
        const extra = lowerWidth ? 1 + Math.max(0, row.room - size * row.w) / lowerWidth : 1;
        const pictures = row.indexes.map(index => {
            const growth = lower(index) ? Math.min(extra, largest * smallest / row.scale, rowHeight * Math.sqrt(aspects[index]) / size) : 1;
            const w = size * Math.max(1, growth) * Math.sqrt(aspects[index]);
            return {index, w: w + frame, h: w / aspects[index] + frame};
        });
        let x = (width - pictures.reduce((sum, {w}) => sum + w, gap * (pictures.length - 1))) / 2;
        for (const {index, w, h} of pictures) {
            boxes[index] = {x, y: y + (rowHeight + frame - h) / 2, w, h};
            x += w + gap;
        }
        y += rowHeight + frame + gap;
    }
    const top = (height - (y - gap)) / 2;
    return boxes.map(box => ({...box, y: box.y + top}));
}

/** Picture sizes in the original grid of equal cells, for comparison. */
export function originalPictures({aspects, width, height, gap, frame, columns}: VideoTilingInput): {w: number; h: number}[] {
    const {cols, rows} = columns === null
        ? computeOptimalTiling(aspects.length, width, height, [gap, gap]) : tilingFromColumns(aspects.length, columns);
    const span = Math.max(1, Math.floor(12 / cols));
    const cellWidth = span * (width - 11 * gap) / 12 + (span - 1) * gap - frame;
    const cellHeight = Math.max(30, (height - (rows - 1) * gap) / rows) - frame;
    return aspects.map(aspect => {
        const h = Math.min(cellHeight, cellWidth / aspect);
        return {w: aspect * h, h};
    });
}

export function arrangeVideos(input: VideoTilingInput): VideoTiling {
    const {aspects, columns, frame, previousKey, chosenKey} = input;
    const count = aspects.length;
    if (count === 0) return {key: 'empty', boxes: [], alternatives: []};
    const candidates = columns !== null ? [evenRows(count, Math.max(1, Math.min(columns, count)))]
        : count <= MAX_UNEVEN_ROWS && !sameShape(aspects) ? rowLengths(count)
            : Array.from({length: count}, (_, index) => balancedRows(count, index + 1));
    const natural = count === 1 ? null
        : aspects.every(aspect => aspect < 1) ? 1 : aspects.every(aspect => aspect > 1) ? count : null;
    const arrangements = candidates.map(lengths => {
        const boxes = fitRows(lengths, input);
        const size = boxes.reduce((sum, box) => sum + Math.sqrt((box.w - frame) * (box.h - frame)), 0);
        const unevenness = Math.max(...lengths) - Math.min(...lengths);
        return {
            key: lengths.join('-'), boxes, size,
            score: size * UNEVEN_ROWS_PENALTY ** unevenness * (lengths.length === natural ? NATURAL_DIRECTION_BONUS : 1),
        };
    });
    let automatic = arrangements[0];
    for (const candidate of arrangements) if (candidate.score > automatic.score * 1.0001) automatic = candidate;
    const previous = arrangements.find(({key}) => key === previousKey);
    if (previous && previous.score * SWITCH_THRESHOLD >= automatic.score) automatic = previous;

    const others = arrangements.filter(({key}) => key !== automatic.key).sort((a, b) => b.score - a.score)
        .filter(({size}, index) => index === 0 || size >= automatic.size * MIN_ALTERNATIVE_SIZE);
    const {key, boxes} = arrangements.find(candidate => candidate.key === chosenKey) ?? automatic;
    return {key, boxes, alternatives: [automatic, ...others].slice(0, MAX_ALTERNATIVES).map(arrangement => arrangement.key)};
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
