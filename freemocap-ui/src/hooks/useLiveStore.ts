import {useSyncExternalStore} from 'react';

interface LiveStore<Snapshot> {
    subscribe: (callback: () => void) => () => void;
    getSnapshot: () => Snapshot;
}

const all = <Snapshot>(snapshot: Snapshot) => snapshot;

/** What a store that changes with the stream shows right now, or the part of it a component needs. */
export function useLiveStore<Snapshot>(store: LiveStore<Snapshot>): Snapshot;
export function useLiveStore<Snapshot, Part extends string | number | boolean | null>(
    store: LiveStore<Snapshot>, select: (snapshot: Snapshot) => Part): Part;
export function useLiveStore(store: LiveStore<unknown>, select: (snapshot: unknown) => unknown = all): unknown {
    const read = () => select(store.getSnapshot());
    return useSyncExternalStore(store.subscribe, read, read);
}
