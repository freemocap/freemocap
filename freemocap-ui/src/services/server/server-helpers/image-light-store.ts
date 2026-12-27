import type {ImageLight} from './image-light';

export class ImageLightStore {
    private readonly latest = new Map<string, ImageLight>();
    private readonly subscribers = new Set<() => void>();

    readonly subscribe = (callback: () => void): (() => void) => {
        this.subscribers.add(callback);
        return () => { this.subscribers.delete(callback); };
    };
    readonly get = (cameraId: string): ImageLight | undefined => this.latest.get(cameraId);

    receive(cameraId: string, light: ImageLight): void {
        this.latest.set(cameraId, light);
        for (const callback of this.subscribers) callback();
    }

    clear(): void {
        this.latest.clear();
        for (const callback of this.subscribers) callback();
    }
}
