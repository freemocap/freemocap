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
            const [resetKey, setResetKey] = useState(0); window.resetPlayback = () => setResetKey(resetKey + 1);
            const videos = Object.keys(window.cameras).map(id => ({videoId: id, filename: id + '_a_rather_long_recording_name.mp4', streamUrl: ''}));
            const controller = {settings: {showOverlays: true}, allReady: true, videosReady: videos.length, erroredVideos: new Set(window.broken ?? []), setVideoRef: none, setFrameOverlayRef: none};
            return <div style={{width: '100%', height: '100%'}}><SyncedVideoPlayer videos={videos} manualColumns={null} resetKey={resetKey} rearrangeKey={0} controller={controller}/></div>;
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

async function expectTidy(page: Page, aspects: number[], frame = 4): Promise<void> {
    await settle(page);
    const boxes = await tiles(page);
    expect(boxes).toHaveLength(aspects.length);
    const space = (await page.locator('.react-grid-layout').locator('..').boundingBox())!;
    boxes.forEach((box, index) => {
        // Whole pixels leave at most a hairline beside a picture.
        expect(Math.abs((box.h - frame) * aspects[index] - (box.w - frame)), `video ${index} fills its tile`).toBeLessThan(3);
        expect(box.x).toBeGreaterThan(space.x - 1); expect(box.y).toBeGreaterThan(space.y - 1);
        expect(box.x + box.w).toBeLessThan(space.x + space.width + 1); expect(box.y + box.h).toBeLessThan(space.y + space.height + 1);
        for (const other of boxes.slice(index + 1)) {
            expect(box.x + box.w <= other.x + 1 || other.x + other.w <= box.x + 1 || box.y + box.h <= other.y + 1 || other.y + other.h <= box.y + 1, 'videos do not overlap').toBe(true);
        }
    });
}

/** Cameras read left to right, then top to bottom, and are close in size. */
async function expectOrdered(page: Page): Promise<void> {
    const boxes = await tiles(page), areas = boxes.map(({w, h}) => (w - 4) * (h - 4));
    boxes.slice(1).forEach((next, index) => {
        const box = boxes[index];
        expect(next.y >= box.y + box.h - 1 || next.x >= box.x + box.w - 1, `camera ${index + 1} follows ${index}`).toBe(true);
    });
    expect(Math.max(...areas) / Math.min(...areas)).toBeLessThan(1.55);
}

async function drag(page: Page, from: {x: number; y: number}, to: {x: number; y: number}): Promise<void> {
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, {steps: 5}); await page.mouse.move(to.x, to.y, {steps: 5});
    await page.mouse.up(); await settle(page);
}
const middle = (box: {x: number; y: number; w: number; h: number}) => ({x: box.x + box.w / 2, y: box.y + box.h / 2});

test('rotating, unplugging and adding cameras keeps every video whole, in view and on the same canvas', async ({page}) => {
    await open(page, {a: L, b: L, c: L});
    await expectTidy(page, [L, L, L]);
    await page.evaluate(() => document.querySelectorAll('canvas').forEach((canvas, index) => {canvas.dataset.original = String(index);}));
    for (const aspects of [[P, L, L], [P, P, L], [P, P, P], [L, P, P], [P, L, P], [L, L, L]]) {
        await page.evaluate(([a, b, c]) => (window as any).setCameras({a, b, c}), aspects);
        await expectTidy(page, aspects);
        await expectOrdered(page);
    }
    // A replaced canvas would restart the camera's picture.
    expect(await page.locator('canvas[data-original]').count()).toBe(3);
    await page.evaluate(([P]) => (window as any).setCameras({a: P, c: P}), [P]);
    await expectTidy(page, [P, P]);
    await page.evaluate(([L, P]) => (window as any).setCameras({a: P, b: L, c: P, d: L, e: 4 / 3}), [L, P]);
    await expectTidy(page, [P, L, P, L, 4 / 3]);
    await page.setViewportSize({width: 1000, height: 700});
    await expectTidy(page, [P, L, P, L, 4 / 3]);
});

test('dropping a video on another swaps them, survives rotation, and Reset undoes it', async ({page}) => {
    await open(page, {a: P, b: P, c: P});
    const before = await tiles(page);
    await drag(page, middle(before[0]), middle(before[2]));
    const swapped = await tiles(page);
    expect(swapped[0]).toEqual(before[2]); expect(swapped[2]).toEqual(before[0]); expect(swapped[1]).toEqual(before[1]);
    await page.evaluate(([L, P]) => (window as any).setCameras({a: L, b: P, c: P}), [L, P]);
    await expectTidy(page, [L, P, P]);
    await page.evaluate(([P]) => (window as any).setCameras({a: P, b: P, c: P}), [P]);
    await settle(page);
    const [a, , c] = await tiles(page);
    expect([a.x, a.y] > [c.x, c.y] || a.y > c.y || a.x > c.x).toBe(true);
    await page.getByTitle('Grid settings').first().click();
    await page.getByRole('button', {name: 'Reset', exact: true}).click();
    await settle(page);
    expect(await tiles(page)).toEqual(before);
});

test('Rearrange steps through other arrangements and comes back to the first', async ({page}) => {
    await open(page, {a: P, b: P, c: P});
    const first = JSON.stringify(await tiles(page)), seen = [first];
    await page.getByTitle('Grid settings').first().click();
    for (let step = 0; step < 6; step++) {
        await page.getByRole('button', {name: 'Rearrange videos'}).click();
        await expectTidy(page, [P, P, P]);
        await expectOrdered(page);
        const now = JSON.stringify(await tiles(page));
        if (now === first) break;
        expect(seen).not.toContain(now);
        seen.push(now);
    }
    expect(seen.length).toBeGreaterThan(1);
    expect(JSON.stringify(await tiles(page))).toBe(first);
    // A chosen arrangement gives way when a camera is rotated.
    await page.getByRole('button', {name: 'Rearrange videos'}).click();
    await page.evaluate(([L, P]) => (window as any).setCameras({a: L, b: P, c: P}), [L, P]);
    await expectTidy(page, [L, P, P]);
});

test('a small nudge puts the video back, and resizing keeps all videos in view', async ({page}) => {
    await open(page, {a: L, b: P, c: P, d: L});
    const before = await tiles(page), start = middle(before[1]);
    await drag(page, start, {x: start.x + 12, y: start.y + 9});
    expect(await tiles(page)).toEqual(before);
    const handle = (await page.locator('.react-grid-item').first().locator('.react-resizable-handle').boundingBox())!;
    const grip = {x: handle.x + handle.width / 2, y: handle.y + handle.height / 2};
    await drag(page, grip, {x: grip.x + 120, y: grip.y + 90});
    const resized = await tiles(page), space = (await page.locator('.react-grid-layout').locator('..').boundingBox())!;
    expect(resized).not.toEqual(before);
    for (const box of resized) expect(box.x + box.w <= space.x + space.width + 1 && box.y + box.h <= space.y + space.height + 1).toBe(true);
    await page.evaluate(([L, P]) => (window as any).setCameras({a: P, b: P, c: P, d: L}), [L, P]);
    await expectTidy(page, [P, P, P, L]);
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
    await expectTidy(page, [P, L, P, L], 0);
});

test('playback puts camera 10 after camera 2', async ({page}) => {
    await open(page, {cam1: P, cam10: P, cam2: P}, {screen: 'playback'});
    const [one, ten, two] = await tiles(page);
    expect(one.y < two.y || one.x < two.x).toBe(true);
    expect(two.y < ten.y || two.x < ten.x).toBe(true);
});

test('other systems keep the original grid', async ({page}) => {
    await open(page, {a: P, b: P, c: P}, {platform: 'Win32'});
    const boxes = await tiles(page);
    expect(new Set(boxes.map(box => `${Math.round(box.w)}x${Math.round(box.h)}`)).size).toBe(1);
    // Equal cells, whatever shape the videos have.
    expect(Math.abs(boxes[0].w / boxes[0].h - P)).toBeGreaterThan(0.1);
    await page.getByTitle('Grid settings').first().click();
    await expect(page.getByRole('button', {name: 'Rearrange videos'})).toHaveCount(0);
});
