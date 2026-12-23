export const DEVICE_CHANGE_DEBOUNCE_MS = 750;
export const RETRY_DELAY_MS = 1000;

export interface DeviceChangeTarget {
    addEventListener(type: 'devicechange', listener: () => void): void;
    removeEventListener(type: 'devicechange', listener: () => void): void;
}

export interface DeviceChangeDetectionOptions {
    target: DeviceChangeTarget | null | undefined;
    canAutoDetect: () => boolean;
    onDetect: () => void;
    debounceMs?: number;
    schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
    cancel?: (timer: ReturnType<typeof setTimeout>) => void;
}

/**
 * Subscribe to `navigator.mediaDevices` `devicechange` events and trigger one
 * debounced camera detection after USB enumeration bursts settle. While detection is not
 * possible the request is kept and tried again, so a camera change is never missed.
 */
export function subscribeToCameraDeviceChanges({
    target,
    canAutoDetect,
    onDetect,
    debounceMs = DEVICE_CHANGE_DEBOUNCE_MS,
    schedule = setTimeout,
    cancel = clearTimeout,
}: DeviceChangeDetectionOptions): () => void {
    if (!target?.addEventListener || !target?.removeEventListener) {
        return () => {};
    }

    let pendingTimer: ReturnType<typeof setTimeout> | null = null;

    const handleDeviceChange = () => {
        if (pendingTimer !== null) {
            cancel(pendingTimer);
        }
        pendingTimer = schedule(detectWhenPossible, debounceMs);
    };

    const detectWhenPossible = () => {
        pendingTimer = null;
        if (canAutoDetect()) {
            onDetect();
        } else {
            pendingTimer = schedule(detectWhenPossible, RETRY_DELAY_MS);
        }
    };

    target.addEventListener('devicechange', handleDeviceChange);

    return () => {
        target.removeEventListener('devicechange', handleDeviceChange);
        if (pendingTimer !== null) {
            cancel(pendingTimer);
            pendingTimer = null;
        }
    };
}
