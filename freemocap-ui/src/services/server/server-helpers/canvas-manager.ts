import type { SkeletonObservation } from "@/services/server/server-helpers/image-overlay/skeleton-types";
import type { CornerTrace } from "@/services/server/transport/message-contract";
import type { ImageLight } from "@/services/server/server-helpers/image-light";

export interface CanvasWorker {
    worker: Worker;
    canvas: HTMLCanvasElement;
    initialized: boolean;
    /** Width by height of the images it draws, null before the first one. */
    imageAspect: number | null;
}

export class CanvasManager {
    private workers: Map<string, CanvasWorker> = new Map();
    private workerErrors: Map<string, number> = new Map();
    private pendingCanvases: Map<string, HTMLCanvasElement> = new Map();
    private readonly maxWorkerErrors: number = 3;

    // Overlay visibility applies to ALL camera workers. Stored so a worker
    // created mid-stream (camera added) gets current state right after init.
    private visibility: { charuco: boolean; skeleton: boolean } = { charuco: true, skeleton: true };
    private boardView = false;
    private readonly traces = new Map<string, CornerTrace>();
    private isLightMeasured = false;

    constructor(private readonly onLight: (cameraId: string, light: ImageLight) => void) {}

    /**
     * Set or update the canvas for a camera.
     * Only creates a new worker if one doesn't exist or if the canvas has changed.
     */
    public setCanvasForCamera(cameraId: string, canvas: HTMLCanvasElement): boolean {
        // Check if this exact canvas is already set up
        const existing = this.workers.get(cameraId);
        if (existing?.canvas === canvas && existing.initialized) {
            return true;
        }

        // Check if this is a different canvas for the same camera
        if (existing && existing.canvas !== canvas) {
            console.log(`Canvas changed for camera ${cameraId}, recreating worker`);
            this.terminateWorker(cameraId);
        }

        // Store pending canvas in case we need to retry
        this.pendingCanvases.set(cameraId, canvas);

        try {
            const worker = this.createWorker(cameraId);
            const offscreen = canvas.transferControlToOffscreen();

            worker.postMessage(
                { type: 'init', canvas: offscreen },
                [offscreen]
            );

            // Give the freshly-created worker the current overlay state so a camera
            // added mid-stream composites correctly without waiting for the next toggle.
            worker.postMessage({ type: 'visibility', charuco: this.visibility.charuco, skeleton: this.visibility.skeleton });
            worker.postMessage(this.boardViewMessage());
            worker.postMessage({ type: 'trace', trace: this.traces.get(cameraId) ?? null });
            worker.postMessage({ type: 'measureLight', enabled: this.isLightMeasured });

            this.workers.set(cameraId, {
                worker,
                canvas,
                initialized: true,
                imageAspect: null,
            });

            // Reset error count on successful creation
            this.workerErrors.delete(cameraId);
            this.pendingCanvases.delete(cameraId);

            console.log(`Worker created for camera ${cameraId}`);
            return true;

        } catch (error) {
            console.error(`Failed to create worker for camera ${cameraId}:`, error);
            this.recordWorkerError(cameraId);
            return false;
        }
    }

    /**
     * Send a frame to a worker. Creates the worker if it doesn't exist yet.
     * Transfers the raw pixel buffer (ArrayBuffer) — ImageBitmap creation
     * happens in the per-camera worker so GPU uploads are independent.
     *
     * ``skeleton`` is the SAME sample's overlay observation for this camera
     * (the frame message carries images + overlays together), so the
     * worker composites the frame's own overlay — no cross-stream timing.
     */
    public sendFrameToWorker(
        cameraId: string,
        pixelBuffer: ArrayBuffer,
        width: number,
        height: number,
        skeleton: SkeletonObservation | null = null,
    ): boolean {
        const workerInfo = this.workers.get(cameraId);

        if (!workerInfo?.initialized) {
            const pendingCanvas = this.pendingCanvases.get(cameraId);
            if (pendingCanvas) {
                console.log(`Worker not ready for ${cameraId}, attempting to create from pending canvas`);
                if (this.setCanvasForCamera(cameraId, pendingCanvas)) {
                    return this.sendFrameToWorker(cameraId, pixelBuffer, width, height);
                }
            }

            console.warn(`No initialized worker for camera ${cameraId}, dropping frame`);
            return false;
        }

        this.fitViewToImage(workerInfo, width / height);
        try {
            workerInfo.worker.postMessage(
                { type: 'frame', pixelBuffer, width, height, skeleton },
                [pixelBuffer],
            );
            return true;
        } catch (error) {
            console.error(`Failed to send frame to worker ${cameraId}:`, error);
            this.recordWorkerError(cameraId);
            return false;
        }
    }

    /** Give the camera's view the shape of the images that arrive, which the settings can only ask for. */
    private fitViewToImage(workerInfo: CanvasWorker, aspect: number): void {
        const {canvas, imageAspect} = workerInfo;
        // The server scales to whole pixels, which moves the ratio by less than this.
        if (imageAspect !== null && Math.abs(aspect / imageAspect - 1) < 0.01) return;
        const view = canvas.closest<HTMLElement>('.camera-view');
        if (!view) return;
        workerInfo.imageAspect = aspect;
        view.style.setProperty('--image-aspect', String(aspect));
        view.classList.add('has-image');
    }

    /**
     * Terminate a worker for a specific camera
     */
    public terminateWorker(cameraId: string): void {
        const workerInfo = this.workers.get(cameraId);
        if (workerInfo) {
            try {
                workerInfo.worker.terminate();
                console.log(`Worker terminated for camera ${cameraId}`);
            } catch (error) {
                console.error(`Error terminating worker for ${cameraId}:`, error);
            }
            this.workers.delete(cameraId);
        }

        // Also clean up any pending canvas
        this.pendingCanvases.delete(cameraId);
    }

    /**
     * Terminate all workers
     */
    public terminateAllWorkers(): void {
        if (this.workers.size === 0) return;
        console.log(`Terminating all workers (${this.workers.size} active)`);
        for (const [cameraId] of this.workers) {
            this.terminateWorker(cameraId);
        }
        this.workerErrors.clear();
        this.pendingCanvases.clear();
    }

    /**
     * Get list of active camera IDs
     */
    public getActiveCameraIds(): string[] {
        return Array.from(this.workers.keys());
    }

    /**
     * Per-camera display size in physical pixels (CSS size × devicePixelRatio).
     * Read at ack-time from the canvas element — no ResizeObserver, no listeners,
     * no DOM reflow. The backend uses these to downscale JPEGs before encoding,
     * cutting decode time, GPU upload, and bandwidth proportionally.
     */
    public getDisplaySizes(): Record<string, { width: number; height: number }> {
        const sizes: Record<string, { width: number; height: number }> = {};
        const dpr = window.devicePixelRatio || 1;
        for (const [cameraId, { canvas, initialized }] of this.workers) {
            if (!initialized) continue;
            sizes[cameraId] = {
                width: canvas.clientWidth * dpr,
                height: canvas.clientHeight * dpr,
            };
        }
        return sizes;
    }

    /**
     * Check if a worker exists and is initialized for a camera
     */
    public hasWorker(cameraId: string): boolean {
        const worker = this.workers.get(cameraId);
        return worker?.initialized ?? false;
    }

    private createWorker(cameraId: string): Worker {
        const worker = new Worker(
            new URL("./offscreen-renderer.worker.ts", import.meta.url),
            { type: "module" },
        );

        worker.addEventListener("message", ({ data }: MessageEvent<{ type: string; light: ImageLight }>) => {
            if (data.type === "light") this.onLight(cameraId, data.light);
        });

        // Set up error handling
        worker.onerror = (error) => {
            console.error(`Worker error for camera ${cameraId}:`, error);
            this.recordWorkerError(cameraId);
        };

        worker.onmessageerror = (error) => {
            console.error(`Worker message error for camera ${cameraId}:`, error);
        };

        return worker;
    }

    /** Toggle which overlay types every camera worker composites. */
    public setOverlayVisibility(charuco: boolean, skeleton: boolean): void {
        this.visibility = { charuco, skeleton };
        for (const { worker, initialized } of this.workers.values()) {
            if (initialized) worker.postMessage({ type: "visibility", charuco, skeleton });
        }
    }

    /** Have every camera worker report how bright its images are, before anything is drawn over them. */
    public setLightMeasured(enabled: boolean): void {
        this.isLightMeasured = enabled;
        for (const { worker, initialized } of this.workers.values()) {
            if (initialized) worker.postMessage({ type: "measureLight", enabled });
        }
    }

    /** Show only the image, the board corners and where they have been, for calibrating. */
    public setBoardView(enabled: boolean): void {
        this.boardView = enabled;
        for (const { worker, initialized } of this.workers.values()) {
            if (initialized) worker.postMessage(this.boardViewMessage());
        }
    }

    /** Null clears it. The decoder hands out the same bytes for as long as they do not change. */
    public setTrace(cameraId: string, trace: CornerTrace | null): void {
        if (this.traces.get(cameraId)?.bits === trace?.bits) return;
        if (trace) this.traces.set(cameraId, trace);
        else this.traces.delete(cameraId);
        const workerInfo = this.workers.get(cameraId);
        if (workerInfo?.initialized) workerInfo.worker.postMessage({ type: "trace", trace });
    }

    public clearTraces(): void {
        for (const cameraId of [...this.traces.keys()]) this.setTrace(cameraId, null);
    }

    private boardViewMessage() {
        return { type: "boardView", enabled: this.boardView, pixelRatio: window.devicePixelRatio || 1 };
    }

    private recordWorkerError(cameraId: string): void {
        const errorCount = (this.workerErrors.get(cameraId) ?? 0) + 1;
        this.workerErrors.set(cameraId, errorCount);

        if (errorCount >= this.maxWorkerErrors) {
            console.error(
                `Worker for camera ${cameraId} has failed ${errorCount} times, disabling. ` +
                `Worker will be recreated if canvas is set again.`
            );
            this.terminateWorker(cameraId);
        }
    }

}
