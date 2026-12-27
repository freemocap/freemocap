export interface ImageLight {
    /** 32 counts from black to white. */
    bins: Uint16Array<ArrayBuffer>;
    /** From 0 to 255. Recommend looks for an exposure that brings this near the middle. */
    mean: number;
    /** The share of the image that is as good as white, from 0 to 1. */
    overexposed: number;
}

const BIN_COUNT = 32;
/** So many points tell as much as all pixels, in a tenth of a millisecond at most. */
const SAMPLE_COUNT = 3600;
const WHITE = 250;

export function measureLight(rgba: Uint8Array, width: number, height: number): ImageLight {
    const step = Math.max(1, Math.round(Math.sqrt(width * height / SAMPLE_COUNT)));
    const first = step >> 1;
    const bins = new Uint16Array(BIN_COUNT);
    let sum = 0, white = 0, count = 0;
    for (let y = first; y < height; y += step) {
        for (let x = first, i = (y * width + first) * 4; x < width; x += step, i += step * 4) {
            const brightness = (rgba[i] + rgba[i + 1] + rgba[i + 2]) / 3;
            bins[brightness * BIN_COUNT / 256 | 0]++;
            sum += brightness;
            count++;
            if (brightness >= WHITE) white++;
        }
    }
    return {bins, mean: sum / count, overexposed: white / count};
}

/** Measures the images of one camera while somebody looks at the result, as often as the eye needs it. */
export class LightMeter {
    private static readonly INTERVAL_MS = 250;
    private measuredAt = -Infinity;

    isOn = false;

    /** Null for the images it leaves out, which cost nothing. */
    measure(pixels: ArrayBuffer, width: number, height: number, now = performance.now()): ImageLight | null {
        if (!this.isOn || now - this.measuredAt < LightMeter.INTERVAL_MS) return null;
        this.measuredAt = now;
        return measureLight(new Uint8Array(pixels), width, height);
    }
}
