import type {CornerTrace} from '../../transport/message-contract';
import {BaseOverlayRenderer} from './image-overlay-system';
import type {SkeletonObservation} from './skeleton-types';

const BOARD_CORNER = /^CharucoCorner-\d+$/;
const GREEN = [58, 214, 104] as const;
const TRACE_ALPHA = 0.34;
const CORNER_RADIUS = 2.2;  // CSS pixels

/** One camera in the calibration view: its image, dimly where board corners have been, brightly where they are. */
export class BoardOverlayRenderer extends BaseOverlayRenderer {
    private trace: {canvas: OffscreenCanvas; cellPx: number} | null = null;
    private pixelRatio = 1;

    setPixelRatio(pixelRatio: number): void {
        this.pixelRatio = pixelRatio;
    }

    setTrace(trace: CornerTrace | null): void {
        if (trace === null) {
            this.trace = null;
            return;
        }
        const {columns, rows, bits, cell_px: cellPx} = trace;
        const pixels = new Uint8ClampedArray(columns * rows * 4);
        for (let cell = 0; cell < columns * rows; cell++) {
            if (bits[cell >> 3] & (0b10000000 >> (cell & 7))) pixels.set([...GREEN, 255 * TRACE_ALPHA], cell * 4);
        }
        const canvas = new OffscreenCanvas(columns, rows);
        canvas.getContext('2d')!.putImageData(new ImageData(pixels, columns, rows), 0, 0);
        this.trace = {canvas, cellPx};
    }

    async compositeFrame(sourceBitmap: ImageBitmap, observation: SkeletonObservation | null): Promise<ImageBitmap> {
        this.prepareCanvas(sourceBitmap, observation?.image_width, observation?.image_height);
        if (this.trace && observation) {
            const {canvas, cellPx} = this.trace;
            this.ctx.imageSmoothingEnabled = false;
            this.ctx.drawImage(canvas, 0, 0, canvas.width * cellPx * this.scaleX, canvas.height * cellPx * this.scaleY);
            this.ctx.imageSmoothingEnabled = true;
        }
        this.ctx.fillStyle = `rgb(${GREEN.join(' ')})`;
        for (const {names, columns, data} of observation?.pointLayers ?? []) {
            const x = columns.indexOf('x'), y = columns.indexOf('y');
            for (let row = 0; row < names.length; row++) {
                const corner = {x: data[row * columns.length + x] * this.scaleX, y: data[row * columns.length + y] * this.scaleY};
                if (!this.isValidPoint(corner) || !BOARD_CORNER.test(names[row])) continue;
                this.ctx.beginPath();
                this.ctx.arc(corner.x, corner.y, CORNER_RADIUS * this.pixelRatio, 0, 2 * Math.PI);
                this.ctx.fill();
            }
        }
        return this.createBitmap(sourceBitmap);
    }
}
