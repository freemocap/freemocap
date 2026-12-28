import {OverlayLayer, type OverlayFrame} from '../transport/frame-types';
import type {PipelineDiagnostics} from '../transport/message-contract';
import {ThrottledNotifier} from './throttled-notifier';

const BOARD_CORNER = /(^|\.)CharucoCorner-\d+$/;
/** What the server needs to say that a camera sees the board. */
const MIN_CORNERS = 6;
/** About three seconds. */
const WINDOW_FRAMES = 90;

export interface CameraBoardCheck {
    sees: boolean;
    /** Reprojection error of the loaded calibration on the board, over the last frames in which this camera saw it. */
    medianPx: number | null;
    p90Px: number | null;
}

const UNSEEN: CameraBoardCheck = {sees: false, medianPx: null, p90Px: null};

function percentile(sorted: Float32Array, share: number): number {
    const position = share * (sorted.length - 1), below = Math.floor(position), above = Math.min(below + 1, sorted.length - 1);
    return sorted[below] + (position - below) * (sorted[above] - sorted[below]);
}

/** Which cameras see the board right now, and how well the loaded calibration fits it. A camera that live tracking has
 *  not looked at yet is left out. */
export class LiveBoardCheck {
    private readonly sees = new Map<string, boolean>();
    private readonly errorsPx = new Map<string, number[][]>();
    private shown: Readonly<Record<string, CameraBoardCheck>> = {};
    private readonly notifier = new ThrottledNotifier(() => { this.shown = this.summarize(); }, 100);

    readonly subscribe = this.notifier.subscribe;
    readonly getSnapshot = (): Readonly<Record<string, CameraBoardCheck>> => this.shown;

    addOverlay({cameraId, layer, names, columns, data}: OverlayFrame): void {
        if (layer !== OverlayLayer.DETECTIONS) return;
        const x = columns.indexOf('x');
        let corners = 0;
        for (let row = 0; row < names.length; row++) {
            if (Number.isFinite(data[row * columns.length + x]) && BOARD_CORNER.test(names[row])) corners++;
        }
        this.sees.set(cameraId, corners >= MIN_CORNERS);
        this.notifier.changed();
    }

    addDiagnostics(diagnostics: PipelineDiagnostics | undefined): void {
        for (const block of diagnostics?.reprojection ?? []) {
            if (block.units !== 'pixels') continue;
            const values = new Float32Array(block.data.buffer, block.data.byteOffset, block.data.byteLength / 4);
            const stride = block.columns.length, points = block.point_names.length;
            const corners = block.point_names.flatMap((name, point) => BOARD_CORNER.test(name) ? [point] : []);
            block.source_ids.forEach((cameraId, camera) => {
                const errors = corners.map(point => values[(camera * points + point) * stride]).filter(Number.isFinite);
                if (errors.length === 0) return;
                const frames = this.errorsPx.get(cameraId) ?? [];
                frames.push(errors);
                if (frames.length > WINDOW_FRAMES) frames.shift();
                this.errorsPx.set(cameraId, frames);
            });
        }
        this.notifier.changed();
    }

    /** Live tracking has stopped, or it is another one. */
    clear(): void {
        this.sees.clear();
        this.clearErrors();
    }

    /** Another calibration was loaded. */
    clearErrors(): void {
        this.errorsPx.clear();
        this.notifier.changed();
    }

    private summarize(): Record<string, CameraBoardCheck> {
        const checks: Record<string, CameraBoardCheck> = {};
        for (const cameraId of new Set([...this.sees.keys(), ...this.errorsPx.keys()])) {
            const sorted = Float32Array.from((this.errorsPx.get(cameraId) ?? []).flat()).sort();
            checks[cameraId] = {
                ...UNSEEN, sees: this.sees.get(cameraId) ?? false,
                ...(sorted.length ? {medianPx: percentile(sorted, .5), p90Px: percentile(sorted, .9)} : {}),
            };
        }
        return checks;
    }
}
