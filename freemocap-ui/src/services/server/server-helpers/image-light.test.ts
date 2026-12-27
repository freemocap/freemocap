import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CanvasManager} from './canvas-manager';
import {type ImageLight, LightMeter, measureLight} from './image-light';
import {ImageLightStore} from './image-light-store';

/** An image whose pixels are as bright as `brightness` says for their place from left to right, 0 to 1. */
function image(width: number, height: number, brightness: (x: number) => number): Uint8Array<ArrayBuffer> {
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) rgba.fill(brightness(i % width / width), i * 4, i * 4 + 3);
    return rgba;
}
const total = (bins: Uint16Array) => bins.reduce((sum, count) => sum + count, 0);

/** Puts these browser globals in place for one test. */
async function withGlobals(values: Record<string, unknown>, run: () => Promise<void> | void): Promise<void> {
    const originals = Object.keys(values).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, {configurable: true, writable: true, value});
    try {
        await run();
    } finally {
        for (const [name, original] of originals) {
            if (original) Object.defineProperty(globalThis, name, original);
            else Reflect.deleteProperty(globalThis, name);
        }
    }
}

test('a black image is all in the first bin, a white one all in the last and overexposed', () => {
    const black = measureLight(image(640, 480, () => 0), 640, 480);
    assert.equal(black.bins[0], total(black.bins));
    assert.equal(black.mean, 0);
    assert.equal(black.overexposed, 0);
    const white = measureLight(image(640, 480, () => 255), 640, 480);
    assert.equal(white.bins[31], total(white.bins));
    assert.equal(white.mean, 255);
    assert.equal(white.overexposed, 1);
});

test('a quarter of the image that is too bright counts as a quarter, at every size', () => {
    for (const [width, height] of [[640, 480], [1280, 720], [1920, 1080], [3840, 2160], [480, 640]]) {
        const {bins, mean, overexposed} = measureLight(image(width, height, x => x < 0.75 ? 100 : 255), width, height);
        assert.ok(Math.abs(overexposed - 0.25) < 0.02, `${overexposed} of ${width} x ${height}`);
        assert.ok(Math.abs(mean - 138.75) < 3, `mean ${mean} of ${width} x ${height}`);
        assert.ok(total(bins) < 5000, 'a big image must not take longer than a small one');
    }
});

test('images smaller than the sample are measured too', () => {
    assert.equal(total(measureLight(image(1, 1, () => 128), 1, 1).bins), 1);
    assert.equal(total(measureLight(image(7, 5, () => 128), 7, 5).bins), 35);
});

test('nothing is measured while the histograms are off, and four images a second while they are on', () => {
    const meter = new LightMeter();
    const {buffer} = image(64, 48, () => 90);
    const measured = (from: number) => Array.from({length: 30}, (_, i) => meter.measure(buffer, 64, 48, from + i * 1000 / 30)).filter(Boolean).length;
    assert.equal(measured(0), 0);
    meter.isOn = true;
    assert.equal(measured(1000), 4);
    meter.isOn = false;
    assert.equal(measured(2000), 0);
});

test('each camera has a measurement of its own, and none is left after the histograms were off', () => {
    const store = new ImageLightStore();
    let updates = 0;
    const unsubscribe = store.subscribe(() => { updates++; });
    const light = measureLight(image(64, 48, () => 90), 64, 48);
    store.receive('a', light);
    assert.equal(store.get('a'), light);
    assert.equal(store.get('b'), undefined);
    store.clear();
    assert.equal(store.get('a'), undefined);
    assert.equal(updates, 2);
    unsubscribe();
    store.receive('a', light);
    assert.equal(updates, 2);
});

test('the real camera worker reports the light of the images it draws, and only when asked', async () => {
    let receive: (event: {data: unknown}) => void = () => {};
    const posted: {type: string; light?: ImageLight}[] = [];
    await withGlobals({
        self: {addEventListener: (_: string, callback: typeof receive) => { receive = callback; }, postMessage: (message: {type: string}) => { posted.push(message); }},
        OffscreenCanvas: class { getContext() { return {}; } }, ImageData: class {}, requestAnimationFrame: () => 0,
        createImageBitmap: async () => ({width: 64, height: 48, close() {}}),
    }, async () => {
        await import('./offscreen-renderer.worker');
        const draw = () => receive({data: {type: 'frame', pixelBuffer: image(64, 48, () => 200).buffer, width: 64, height: 48, skeleton: null}});
        const means = () => posted.filter(({type}) => type === 'light').map(({light}) => light!.mean);
        draw();
        assert.deepEqual(means(), []);
        receive({data: {type: 'measureLight', enabled: true}});
        draw(); draw();
        assert.deepEqual(means(), [200], 'the second image follows too closely');
        receive({data: {type: 'measureLight', enabled: false}});
        draw();
        assert.equal(means().length, 1);
        await new Promise(resolve => setTimeout(resolve));
    });
});

test('every camera worker is asked, also one that comes later, and its reports are kept by camera', () => withGlobals({
    URL: class {}, window: {devicePixelRatio: 1}, Worker: class {
        static readonly all: InstanceType<typeof this>[] = [];
        readonly asked: boolean[] = [];
        report: (event: {data: unknown}) => void = () => {};
        constructor() { (this.constructor as unknown as {all: unknown[]}).all.push(this); }
        postMessage(message: {type: string; enabled: boolean}) { if (message.type === 'measureLight') this.asked.push(message.enabled); }
        addEventListener(_: string, listener: (event: {data: unknown}) => void) { this.report = listener; }
    },
}, () => {
    const store = new ImageLightStore();
    const manager = new CanvasManager((cameraId, light) => store.receive(cameraId, light));
    const show = (cameraId: string) => manager.setCanvasForCamera(cameraId, {transferControlToOffscreen: () => ({})} as unknown as HTMLCanvasElement);
    const workers = (globalThis.Worker as unknown as {all: {asked: boolean[]; report: (event: {data: unknown}) => void}[]}).all;
    show('a');
    manager.setLightMeasured(true);
    show('b');
    manager.setLightMeasured(false);
    assert.deepEqual(workers.map(({asked}) => asked), [[false, true, false], [true, false]]);
    const light = measureLight(image(64, 48, () => 90), 64, 48);
    workers[1].report({data: {type: 'light', light}});
    workers[0].report({data: {type: 'initialized'}});
    assert.deepEqual([store.get('a'), store.get('b')], [undefined, light]);
}));
