import {test, expect, type Page} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test.use({channel: process.env.PLAYWRIGHT_CHANNEL || undefined});

// The production streaming page, camera tiles, playback player, menus and stylesheets run.
// Camera pictures, the video files and the WebGL viewport are replaced.
let bundle: Awaited<ReturnType<typeof build>>;
test.beforeAll(async () => {
    bundle = await build({stdin: {contents: `
        import React, {useState} from 'react'; import {createRoot} from 'react-dom/client'; import {Provider} from 'react-redux';
        import './src/index.css';
        import {store} from './src/store/store';
        import {ServerContext} from './src/services/server/server-context';
        import {StreamingViewPage} from './src/pages/StreamingViewPage';
        import {SyncedVideoPlayer} from './src/components/playback/SyncedVideoPlayer';
        const none = () => {};
        const pictures = window.pictures ?? {};
        const canvases = {};
        function draw(id, aspect) {
            const canvas = canvases[id]; if (!canvas) return;
            canvas.width = aspect > 1 ? 960 : Math.round(960 * aspect); canvas.height = aspect > 1 ? Math.round(960 / aspect) : 960;
            const context = canvas.getContext('2d');
            context.fillStyle = '#3a6ea5'; context.fillRect(0, 0, canvas.width, canvas.height);
            if (pictures[id]) {const image = new Image(); image.onload = () => context.drawImage(image, 0, 0, canvas.width, canvas.height); image.src = pictures[id];}
        }
        function Streaming() {
            const [aspects, setAspects] = useState(window.cameras);
            window.setCameras = setAspects;
            React.useEffect(() => {Object.entries(aspects).forEach(([id, aspect]) => draw(id, aspect));});
            const server = {connectedCameraIds: Object.keys(aspects), pictureAspects: aspects, isConnected: true, isFailed: false,
                setCanvasForCamera: (id, canvas) => {canvases[id] = canvas; draw(id, aspects[id]);}, getFps: () => 30, getServerFps: () => 30};
            return <ServerContext.Provider value={server}><StreamingViewPage/></ServerContext.Provider>;
        }
        function Playback() {
            const [cameras, setCameras] = useState(window.cameras); window.setCameras = setCameras;
            const videos = Object.keys(cameras).map(id => ({videoId: id, filename: id + '_a_rather_long_recording_name.mp4', streamUrl: ''}));
            const controller = {settings: {showOverlays: true}, allReady: true, videosReady: videos.length, erroredVideos: new Set(window.broken ?? []), setVideoRef: none, setFrameOverlayRef: none};
            return <div style={{width: '100%', height: '100%'}}><SyncedVideoPlayer videos={videos} manualColumns={null} resetKey={0} controller={controller}/></div>;
        }
        createRoot(document.getElementById('root')).render(<Provider store={store}>
            <main style={{display: 'flex', height: '100vh', paddingTop: 40, boxSizing: 'border-box'}}>{window.screen_ === 'playback' ? <Playback/> : <Streaming/>}</main></Provider>);
    `, resolveDir: resolve('.'), loader: 'tsx'}, bundle: true, write: false, outdir: 'video-tiles-bundle', format: 'esm',
        loader: {'.yaml': 'text', '.svg': 'dataurl', '.png': 'dataurl', '.webp': 'dataurl', '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl'},
        alias: {'@': resolve('src')}, external: ['/images/*', '/fonts/*', '../images/splashmodal_art.webp', '../assets/icons/import-icon.svg'],
        plugins: [{name: 'viewport', setup(builder) {
            builder.onResolve({filter: /components\/viewport3d\/ThreeJsCanvas$/}, args => ({path: args.path, namespace: 'viewport'}));
            builder.onLoad({filter: /.*/, namespace: 'viewport'}, () => ({loader: 'tsx', resolveDir: resolve('.'),
                contents: `import React from 'react'; export function ThreeJsCanvas(){return <div style={{height:'100%',background:'#111b1c'}}/>}`}));
        }}]});
});

const L = 16 / 9, P = 9 / 16;
interface Setup {screen?: 'streaming' | 'playback'; platform?: string; broken?: string[]; pictures?: Record<string, string>; size?: {width: number; height: number}}

async function open(page: Page, cameras: Record<string, number>, {screen = 'streaming', platform = 'MacIntel', broken, pictures, size}: Setup = {}) {
    page.on('pageerror', error => {throw error;});
    await page.route('**/*', route => route.fulfill({contentType: 'text/html', body: '<div id="root"></div>'}));
    await page.route('**/freemocap/streaming/**', route => route.fulfill({json: []}));
    await page.setViewportSize(size ?? {width: 1500, height: 900});
    await page.addInitScript(setup => {
        Object.defineProperty(navigator, 'platform', {get: () => setup.platform});
        Object.assign(window, {cameras: setup.cameras, screen_: setup.screen, broken: setup.broken, pictures: setup.pictures});
    }, {cameras, screen, platform, broken, pictures});
    await page.goto('https://video-tiles.test/');
    for (const output of bundle.outputFiles!.filter(output => output.path.endsWith('.css'))) await page.addStyleTag({content: output.text});
    for (const output of bundle.outputFiles!.filter(output => !output.path.endsWith('.css'))) await page.addScriptTag({content: output.text, type: 'module'});
    await expect(page.locator('.react-grid-item')).toHaveCount(Object.keys(cameras).length);
    await settle(page);
}

/** Waits until the tiles have stopped moving. */
async function settle(page: Page): Promise<void> {
    let previous = '';
    await expect.poll(async () => {
        const now = JSON.stringify(await tiles(page)), same = now === previous;
        previous = now;
        return same;
    }, {intervals: [150]}).toBe(true);
}

const tiles = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.react-grid-item:not(.react-grid-placeholder)')].map(tile => {
    const {x, y, width: w, height: h} = tile.getBoundingClientRect(); return {x, y, w, h};
}));

/** Equal tiles in straight columns that fill the space, cameras in order from top left to bottom right. */
async function expectGrid(page: Page, columns?: number): Promise<void> {
    await settle(page);
    const boxes = await tiles(page), [first] = boxes;
    const space = (await page.locator('.react-grid-layout').locator('..').boundingBox())!;
    const found = boxes.filter(box => Math.abs(box.y - first.y) < 1).length;
    if (columns) expect(found).toBe(columns);
    boxes.forEach((box, index) => {
        expect(Math.abs(box.w - first.w) < 2 && Math.abs(box.h - first.h) < 2, `tile ${index} has the same size`).toBe(true);
        expect(Math.abs(box.x - boxes[index % found].x)).toBeLessThan(2);
        const rowStart = boxes[index - index % found], rowAbove = boxes[index - index % found - 1];
        expect(Math.abs(box.y - rowStart.y)).toBeLessThan(2);
        if (rowAbove) expect(box.y).toBeGreaterThanOrEqual(rowAbove.y + rowAbove.h - 1);
        if (index % found) expect(box.x).toBeGreaterThanOrEqual(boxes[index - 1].x + first.w - 1);
    });
    // The whole space is used, and nothing sticks out of it.
    for (const [used, available] of [[Math.max(...boxes.map(box => box.x + box.w)) - space.x, space.width], [Math.max(...boxes.map(box => box.y + box.h)) - space.y, space.height]]) {
        expect(used).toBeGreaterThan(available * 0.98); expect(used).toBeLessThan(available + 1.5);
    }
}

async function drag(page: Page, from: {x: number; y: number}, to: {x: number; y: number}): Promise<void> {
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, {steps: 5}); await page.mouse.move(to.x, to.y, {steps: 5});
    await page.mouse.up(); await settle(page);
}
const middle = (box: {x: number; y: number; w: number; h: number}) => ({x: box.x + box.w / 2, y: box.y + box.h / 2});

test('rotating, unplugging and adding cameras keeps an even grid and the same canvases', async ({page}) => {
    await open(page, {a: L, b: L, c: L});
    await expectGrid(page, 1);
    await page.evaluate(() => document.querySelectorAll('canvas').forEach((canvas, index) => {canvas.dataset.original = String(index);}));
    for (const aspects of [[P, L, L], [P, P, L], [P, P, P], [L, P, P], [P, L, P], [L, L, L]]) {
        await page.evaluate(([a, b, c]) => (window as any).setCameras({a, b, c}), aspects);
        await expectGrid(page, aspects.every(aspect => aspect === P) ? 3 : undefined);
    }
    // A replaced canvas would restart the camera's picture.
    expect(await page.locator('canvas[data-original]').count()).toBe(3);
    await page.evaluate(([P]) => (window as any).setCameras({a: P, c: P}), [P]);
    await expectGrid(page, 2);
    await page.evaluate(([L, P]) => (window as any).setCameras({a: P, b: L, c: P, d: L, e: 4 / 3}), [L, P]);
    await expectGrid(page);
    await page.setViewportSize({width: 1000, height: 700});
    await expectGrid(page);
});

test('dropping a video on another swaps them', async ({page}) => {
    await open(page, {a: P, b: P, c: P});
    const before = await tiles(page);
    await drag(page, middle(before[0]), middle(before[2]));
    const swapped = await tiles(page);
    expect(swapped[0]).toEqual(before[2]); expect(swapped[2]).toEqual(before[0]); expect(swapped[1]).toEqual(before[1]);
});

test('camera settings open whole from a narrow tile', async ({page}) => {
    await open(page, Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map(id => [id, P])), {size: {width: 900, height: 600}});
    const before = await tiles(page);
    expect(Math.min(...before.map(tile => tile.w))).toBeLessThan(300);
    await page.locator('.react-grid-item').first().locator('button:has(.settings-icon), .settings-icon').first().click();
    const settings = page.locator('.camera-settings-container');
    await expect(settings).toBeVisible();
    const box = (await settings.boundingBox())!;
    expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= 900 && box.y + box.height <= 600).toBe(true);
    const onTop = await settings.evaluate(panel => {
        const {left, right, top, bottom} = panel.getBoundingClientRect();
        return [[left + 5, top + 5], [right - 5, top + 5], [left + 5, bottom - 5], [right - 5, bottom - 5]]
            .every(([x, y]) => panel.contains(document.elementFromPoint(x, y)));
    });
    expect(onTop).toBe(true);
    // Dragging inside the settings must not move the tile behind them.
    await drag(page, {x: box.x + 60, y: box.y + 20}, {x: box.x + 200, y: box.y + 200});
    expect(await tiles(page)).toEqual(before);
    await page.mouse.click(5, 595);
    await expect(settings).toHaveCount(0);
});

test('playback follows the shape of the videos once all are open, even if one is broken', async ({page}) => {
    await open(page, {a: P, b: L, c: P, d: L}, {screen: 'playback', broken: ['d'], size: {width: 900, height: 800}});
    const report = (index: number, width: number, height: number) => page.locator('video').nth(index).evaluate((video, [width, height]) => {
        Object.defineProperties(video, {videoWidth: {value: width, configurable: true}, videoHeight: {value: height, configurable: true}});
        video.dispatchEvent(new Event('loadedmetadata'));
    }, [width, height]);
    const waiting = await tiles(page);
    await report(0, 720, 1280); await report(1, 1280, 720); await settle(page);
    expect(await tiles(page)).toEqual(waiting);
    await report(2, 720, 1280);
    await expectGrid(page);
    await report(1, 720, 1280); await expectGrid(page);
});

test('playback puts camera 10 after camera 2', async ({page}) => {
    await open(page, {cam1: P, cam10: P, cam2: P}, {screen: 'playback'});
    const [one, ten, two] = await tiles(page);
    expect(one.y < two.y || one.x < two.x).toBe(true);
    expect(two.y < ten.y || two.x < ten.x).toBe(true);
});

for (const screen of ['streaming', 'playback'] as const) test(`${screen} shows every video from 1 to 100`, async ({page}) => {
    const ids = (count: number) => Array.from({length: count}, (_, index) => `cam${index}`);
    const shapes = (count: number) => Object.fromEntries(ids(count).map((id, index) => [id, index % 3 ? P : L]));
    await open(page, shapes(1), {screen, size: {width: 960, height: 720}});
    for (const count of [2, 3, 5, 7, 9, 12, 13, 17, 30, 100, 4, 1]) {
        await page.evaluate(cameras => (window as any).setCameras(cameras), shapes(count));
        await expect(page.locator('.react-grid-item')).toHaveCount(count);
        await expectGrid(page, count > 12 ? Math.ceil(Math.sqrt(count)) : undefined);
    }
});

test('every number of columns keeps every camera in view', async ({page}) => {
    await open(page, Object.fromEntries(Array.from({length: 100}, (_, index) => [`cam${index}`, P])), {size: {width: 960, height: 720}});
    await page.getByTitle('Grid settings').first().click();
    const field = page.locator('.modal-container input[type="text"], .modal-container input[type="number"], .modal-container input:not([type])').first();
    for (const columns of [12, 7, 5, 11, 1]) {
        await field.fill(String(columns)); await field.press('Enter'); await field.blur();
        await expectGrid(page, columns);
    }
});

test('other systems ignore the shapes of the videos', async ({page}) => {
    await open(page, {a: P, b: P, c: P}, {platform: 'Win32'});
    const before = await tiles(page);
    await page.evaluate(([L]) => (window as any).setCameras({a: L, b: L, c: L}), [L]);
    await settle(page);
    expect(await tiles(page)).toEqual(before);
});
