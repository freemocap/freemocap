import assert from 'node:assert/strict';
import {test} from 'node:test';
import superjson from 'superjson';

Object.assign(globalThis, {localStorage: {getItem: () => null, setItem: () => undefined, removeItem: () => undefined}});

let picked: string | null = null;
const asked: unknown[] = [];
Object.assign(globalThis, {window: Object.assign(globalThis, {electronAPI: {baseDataFolder: 'C:\\data', invoke: async (path: string, input: unknown) => { asked.push([path, input]); return superjson.serialize(picked); }}})});

test('a recording that is opened is the one Playback shows, wherever it lies', async () => {
    const {store} = await import('@/store');
    const {recordingOpened} = await import('./open-recording');
    store.dispatch(recordingOpened({path: 'D:\\study\\walk 1'}));
    const {recordingName, baseDirectory, origin} = store.getState().activeRecording;
    assert.deepEqual([recordingName, baseDirectory, origin], ['walk 1', 'D:/study', 'browsed']);
});

test('choosing asks for a folder, beginning where the recordings are, and nothing changes when none is picked', async () => {
    const {store} = await import('@/store');
    const {chooseRecording} = await import('./open-recording');
    const before = store.getState().activeRecording;
    assert.equal(await store.dispatch(chooseRecording()), false);
    assert.deepEqual(asked, [['fileSystem.selectDirectory', {defaultPath: 'D:/study'}]]);
    assert.equal(store.getState().activeRecording, before);
    picked = 'D:\\other\\jump\\';
    assert.equal(await store.dispatch(chooseRecording()), true);
    assert.deepEqual([store.getState().activeRecording.recordingName, store.getState().activeRecording.baseDirectory], ['jump', 'D:/other']);
});
