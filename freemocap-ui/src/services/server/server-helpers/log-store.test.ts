import assert from 'node:assert/strict';
import {test} from 'node:test';
import {encode} from 'cbor-x';
import {decodeMessage} from '@freemocap/client';
import {LogStore} from './log-store';

const record = {
    name: 'worker', msg: 'frame', args: [], levelname: 'INFO', levelno: 20,
    pathname: 'worker.py', filename: 'worker.py', module: 'worker', lineno: 1,
    funcName: 'run', created: 1, msecs: 0, relativeCreated: 0, threadName: 'worker',
    processName: 'worker', process: 9, delta_t: '', message: 'frame', asctime: '',
    formatted_message: 'frame', type: 'log',
};
const encodeLog = (thread: unknown) => encode({
    version: 0, kind: 'log', timestamp: 0, sequence: 0, record: {...record, thread},
});
const ids = [2n ** 53n - 1n, 2n ** 53n, 2n ** 53n + 1n, 2n ** 64n - 1n];
const expected = [Number.MAX_SAFE_INTEGER, '9007199254740992', '9007199254740993', '18446744073709551615'];

test('the shared client accepts exact unsigned integer IDs on the wire', () => {
    for (const [index, id] of ids.entries()) {
        const message = decodeMessage(encodeLog(id));
        assert.ok(message?.kind === 'log');
        assert.equal(message.record.thread, expected[index]);
    }
    for (const invalid of [2 ** 53, Number(2n ** 53n + 1n), -1, 0.5, NaN, 2n ** 64n, -1n, '1', 'worker', null]) {
        assert.throws(() => decodeMessage(encodeLog(invalid)));
    }
});

test('refresh restores the latest 300 records with exact IDs and a fresh session starts empty', () => {
    const values = new Map<string, string>();
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
    }});
    try {
        const store = new LogStore();
        for (let i = 0; i < 304; i++) {
            const message = decodeMessage(encodeLog(ids[i % ids.length]));
            assert.ok(message?.kind === 'log');
            store.add({...message.record, created: i});
        }
        store.persistNow();
        assert.equal(store.getSnapshot().entries.length, 304);
        const entries = new LogStore().getSnapshot().entries;
        assert.equal(entries.length, 300);
        assert.equal(entries[0].created, 4);
        assert.deepEqual(entries.slice(-4).map(entry => entry.thread), expected);
        const stored = [1, '2', ...expected, '001', '', 'bad', '18446744073709551616', -1, 2 ** 53];
        values.set('freemocap_log_store', JSON.stringify(stored.map(thread => ({...record, thread}))));
        assert.deepEqual(new LogStore().getSnapshot().entries.map(entry => entry.thread), [1, 2, ...expected]);
        values.clear();
        assert.equal(new LogStore().getSnapshot().entries.length, 0);
    } finally {
        if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
        else Reflect.deleteProperty(globalThis, 'sessionStorage');
    }
});
