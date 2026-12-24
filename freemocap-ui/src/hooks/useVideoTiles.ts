import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {noCompactor, type Layout, type LayoutItem} from 'react-grid-layout';
import {arrangeVideos, makeRoomForResizedTile, type Box} from '@/utils/videoTiling';
import type {UseGridLayoutResult} from '@/hooks/useGridLayout';

const DEFAULT_ASPECT = 16 / 9;
const MIN_TILE_SIZE = 60;
/** A video dropped this close to its place goes back there. */
const NUDGE = 24;
// The original pushes tiles away while dragging. Here the others stay put until the drop.
const COMPACTOR = {...noCompactor, allowOverlap: true};

interface VideoTilesOptions {
    itemIds: string[];
    /** Width / height of each picture as it is shown, rotation included. */
    aspects: Record<string, number>;
    gap: number;
    /** Width and height the tile's border adds. */
    frame: number;
    manualColumns: number | null;
    /** Increment to undo everything done by hand. */
    resetKey: number;
    /** Increment to show the next arrangement. */
    rearrangeKey: number;
}

type TileHandlers = UseGridLayoutResult['gridHandlers'];

const contains = (tile: LayoutItem, x: number, y: number): boolean =>
    x >= tile.x && x <= tile.x + tile.w && y >= tile.y && y <= tile.y + tile.h;
const overlaps = (a: LayoutItem, b: LayoutItem): boolean =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Tiles that follow the shape of their videos. Dropping a video on another swaps the two, and
 * that order is kept when cameras rotate, leave or come back. The grid unit is one pixel.
 */
export function useVideoTiles({itemIds, aspects, gap, frame, manualColumns, resetKey, rearrangeKey}: VideoTilesOptions) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [{width, height}, setSize] = useState({width: 800, height: 600});
    useEffect(() => {
        const target = containerRef.current?.parentElement;
        if (!target) return;
        const measure = (): void => {
            const rect = target.getBoundingClientRect();
            // Hidden panels measure 0: keep the arrangement they had.
            if (rect.width < 1 || rect.height < 1) return;
            setSize(previous => {
                const next = {width: Math.floor(rect.width), height: Math.floor(rect.height)};
                return next.width === previous.width && next.height === previous.height ? previous : next;
            });
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(target);
        return () => observer.disconnect();
    }, []);

    const [swappedOrder, setSwappedOrder] = useState<string[]>([]);
    // Tiles placed or resized by hand, as fractions of the space so that they follow the window.
    const [handPlaced, setHandPlaced] = useState<Record<string, Box> | null>(null);
    const [chosenKey, setChosenKey] = useState<string>();
    // The grid keeps showing a dropped tile where it was dropped until it gets a different layout.
    const [drops, setDrops] = useState(0);

    const identity = JSON.stringify(itemIds);
    const order = useMemo(() => {
        const present: string[] = JSON.parse(identity);
        const remaining = swappedOrder.filter(id => present.includes(id));
        const swapped = new Set(remaining);
        // Swapped cameras take each other's places; new ones stay where they would be by default.
        return present.map(id => swapped.has(id) ? remaining.shift()! : id);
    }, [identity, swappedOrder]);
    const shapes = JSON.stringify(order.map(id => aspects[id] > 0 ? aspects[id] : DEFAULT_ASPECT));

    useEffect(() => {
        setHandPlaced(null);
        setChosenKey(undefined);
    }, [identity, shapes, manualColumns, resetKey]);
    useEffect(() => {setSwappedOrder([]);}, [resetKey]);

    const arrangementKey = useRef<string | undefined>(undefined);
    const arrangement = useMemo(() => {
        const tiling = arrangeVideos({
            aspects: JSON.parse(shapes), width, height, gap, frame, columns: manualColumns, previousKey: arrangementKey.current, chosenKey,
        });
        arrangementKey.current = tiling.alternatives[0];
        return tiling;
    }, [shapes, width, height, gap, frame, manualColumns, chosenKey]);

    const handledRearrange = useRef(rearrangeKey);
    useEffect(() => {
        if (handledRearrange.current === rearrangeKey) return;
        handledRearrange.current = rearrangeKey;
        setHandPlaced(null);
        const {key, alternatives} = arrangement;
        // With tiles placed by hand, the first step is back to the arrangement they came from.
        if (!handPlaced) setChosenKey(alternatives[(alternatives.indexOf(key) + 1) % alternatives.length]);
    }, [rearrangeKey, arrangement, handPlaced]);

    const layout = useMemo((): (LayoutItem & {drops: number})[] => order.map((id, index) => {
        const placed = handPlaced?.[id];
        const box = placed
            ? {x: placed.x * width, y: placed.y * height, w: placed.w * width, h: placed.h * height} : arrangement.boxes[index];
        const x = Math.round(box.x), y = Math.round(box.y);
        return {i: id, x, y, w: Math.max(1, Math.round(box.x + box.w) - x), h: Math.max(1, Math.round(box.y + box.h) - y),
            minW: MIN_TILE_SIZE, minH: MIN_TILE_SIZE, drops};
    }), [order, arrangement, handPlaced, width, height, drops]);

    const placeByHand = useCallback((tiles: readonly Box[], ids: string[]): void => {
        setHandPlaced(Object.fromEntries(tiles.map((tile, index) => [ids[index],
            {x: tile.x / width, y: tile.y / height, w: tile.w / width, h: tile.h / height}])));
    }, [width, height]);

    const onDragStop = useCallback<TileHandlers['onDragStop']>((_layout, _before, dropped) => {
        setDrops(count => count + 1);
        if (!dropped) return;
        const start = layout.find(tile => tile.i === dropped.i);
        if (!start || Math.hypot(dropped.x - start.x, dropped.y - start.y) < NUDGE) return;
        const others = layout.filter(tile => tile.i !== dropped.i);
        const target = others.find(tile => contains(tile, dropped.x + dropped.w / 2, dropped.y + dropped.h / 2));
        if (target) {
            setSwappedOrder(order.map(id => id === dropped.i ? target.i : id === target.i ? dropped.i : id));
            setHandPlaced(null);
        } else if (!others.some(tile => overlaps(tile, dropped))) {
            const y = Math.max(0, Math.min(dropped.y, height - dropped.h));
            placeByHand(layout.map(tile => tile.i === dropped.i ? {...tile, x: dropped.x, y} : tile), layout.map(tile => tile.i));
        }
    }, [layout, order, height, placeByHand]);

    const onResizeStop = useCallback((resized: Layout) => {
        setDrops(count => count + 1);
        const changed = resized.findIndex(tile => {
            const before = layout.find(({i}) => i === tile.i);
            return before && (before.w !== tile.w || before.h !== tile.h);
        });
        if (changed < 0) return;
        placeByHand(makeRoomForResizedTile([...resized], changed, width, height, gap), resized.map(tile => tile.i));
    }, [layout, placeByHand, width, height, gap]);

    const gridHandlers = useMemo((): TileHandlers => ({
        onLayoutChange: () => {}, onDragStart: () => {}, onDragStop, onResizeStop,
    }), [onDragStop, onResizeStop]);
    const gridConfig = useMemo((): UseGridLayoutResult['gridConfig'] => ({
        cols: width, rowHeight: 1, margin: [0, 0], containerPadding: [0, 0],
    }), [width]);

    return {containerRef, width, layout, gridHandlers, gridConfig, compactor: COMPACTOR};
}
