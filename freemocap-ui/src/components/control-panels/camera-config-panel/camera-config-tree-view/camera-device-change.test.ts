import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
    DEVICE_CHANGE_DEBOUNCE_MS,
    DeviceChangeTarget,
    RETRY_DELAY_MS,
    subscribeToCameraDeviceChanges,
} from './camera-device-change';

function createFakeTarget(): DeviceChangeTarget & {emitDeviceChange: () => void; listenerCount: () => number} {
    const listeners = new Set<() => void>();
    return {
        addEventListener(_type, listener) {
            listeners.add(listener);
        },
        removeEventListener(_type, listener) {
            listeners.delete(listener);
        },
        emitDeviceChange() {
            for (const listener of [...listeners]) {
                listener();
            }
        },
        listenerCount: () => listeners.size,
    };
}

function createFakeScheduler() {
    let nextId = 1;
    const pending = new Map<number, {callback: () => void; delayMs: number}>();
    return {
        schedule(callback: () => void, delayMs: number) {
            const id = nextId++;
            pending.set(id, {callback, delayMs});
            return id as unknown as ReturnType<typeof setTimeout>;
        },
        cancel(timer: ReturnType<typeof setTimeout>) {
            pending.delete(timer as unknown as number);
        },
        flushAll() {
            for (const [id, entry] of [...pending.entries()]) {
                pending.delete(id);
                entry.callback();
            }
        },
        pendingDelays: () => [...pending.values()].map(entry => entry.delayMs),
        pendingCount: () => pending.size,
    };
}

test('debounces bursty devicechange events into a single detection call', () => {
    const target = createFakeTarget();
    const scheduler = createFakeScheduler();
    let detectCalls = 0;

    const unsubscribe = subscribeToCameraDeviceChanges({
        target,
        canAutoDetect: () => true,
        onDetect: () => {
            detectCalls += 1;
        },
        schedule: scheduler.schedule,
        cancel: scheduler.cancel,
    });

    target.emitDeviceChange();
    target.emitDeviceChange();
    target.emitDeviceChange();

    assert.equal(detectCalls, 0);
    assert.deepEqual(scheduler.pendingDelays(), [DEVICE_CHANGE_DEBOUNCE_MS]);

    scheduler.flushAll();
    assert.equal(detectCalls, 1);

    unsubscribe();
    assert.equal(target.listenerCount(), 0);
});

test('keeps a camera change until detection is possible again', () => {
    const target = createFakeTarget();
    const scheduler = createFakeScheduler();
    let idle = false;
    let detectCalls = 0;

    const unsubscribe = subscribeToCameraDeviceChanges({
        target,
        canAutoDetect: () => idle,
        onDetect: () => {
            detectCalls += 1;
        },
        schedule: scheduler.schedule,
        cancel: scheduler.cancel,
    });

    target.emitDeviceChange();
    scheduler.flushAll();
    assert.equal(detectCalls, 0);
    assert.deepEqual(scheduler.pendingDelays(), [RETRY_DELAY_MS]);

    idle = true;
    scheduler.flushAll();
    assert.equal(detectCalls, 1);

    unsubscribe();
});

test('cancels pending detection and removes listener on cleanup', () => {
    const target = createFakeTarget();
    const scheduler = createFakeScheduler();
    let detectCalls = 0;

    const unsubscribe = subscribeToCameraDeviceChanges({
        target,
        canAutoDetect: () => true,
        onDetect: () => {
            detectCalls += 1;
        },
        schedule: scheduler.schedule,
        cancel: scheduler.cancel,
    });

    target.emitDeviceChange();
    assert.equal(scheduler.pendingCount(), 1);

    unsubscribe();
    assert.equal(scheduler.pendingCount(), 0);
    assert.equal(target.listenerCount(), 0);

    scheduler.flushAll();
    assert.equal(detectCalls, 0);
});

test('is a safe no-op when navigator.mediaDevices is unavailable', () => {
    const unsubscribe = subscribeToCameraDeviceChanges({
        target: undefined,
        canAutoDetect: () => true,
        onDetect: () => {
            assert.fail('should not detect without mediaDevices');
        },
    });
    unsubscribe();
});
