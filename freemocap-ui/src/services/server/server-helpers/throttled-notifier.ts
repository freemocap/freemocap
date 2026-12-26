/** Tells its subscribers about changes at most once per interval, and always about the last one. */
export class ThrottledNotifier {
    private readonly subscribers = new Set<() => void>();
    private timer: ReturnType<typeof setTimeout> | null = null;
    private notifiedAt = -Infinity;

    constructor(private readonly prepare: () => void, private readonly intervalMs: number) {}

    readonly subscribe = (callback: () => void): (() => void) => {
        this.subscribers.add(callback);
        return () => { this.subscribers.delete(callback); };
    };

    changed(): void {
        if (this.timer !== null) return;
        this.timer = setTimeout(() => {
            this.timer = null;
            this.notifiedAt = performance.now();
            this.prepare();
            for (const callback of this.subscribers) callback();
        }, Math.max(0, this.notifiedAt + this.intervalMs - performance.now()));
    }
}
