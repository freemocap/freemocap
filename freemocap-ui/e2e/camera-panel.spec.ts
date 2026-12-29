import {test, expect, type Page} from '@playwright/test';
import {build} from 'esbuild';
import path from 'node:path';

test.use({channel: process.env.PLAYWRIGHT_CHANNEL || undefined, viewport: {width: 900, height: 900}});
test.describe.configure({timeout: 60_000});

type Configs = Record<string, any>;
const HD = [{width: 1280, height: 720, framerates: [15, 30]}, {width: 640, height: 480, framerates: [15, 30]}];
const NAMES = ['USB Camera', 'Logitech BRIO Ultra HD Webcam (046d:085e)', 'USB Camera'];
const CAMERAS = NAMES.map((name, index) => ({camera_id: `usb${index}`, index, name, usb_version: 'USB 3', supported_modes: HD}));

/** Answers like SkellyCam. No request leaves the page: an app that runs on this computer would act on it. */
class StandInServer {
    readonly applied: Configs[] = [];
    realtimeStarts = 0;
    refusal: string | null = null;
    delayMs = 0;
    private running: Configs | null = null;
    private groups = 0;

    constructor(private readonly page: Page) {}

    async open(): Promise<void> {
        await this.page.route('**/*', async route => {
            const {pathname} = new URL(route.request().url());
            if (pathname === '/') return route.fulfill({contentType: 'text/html', body: '<!doctype html><div id="root"></div>'});
            if (pathname.endsWith('/camera/detect')) return route.fulfill({json: {cameras: CAMERAS}});
            if (pathname.endsWith('/group/apply')) return this.apply(route.request().postDataJSON().camera_configs, answer => route.fulfill(answer));
            if (pathname.endsWith('/realtime/apply')) {
                this.realtimeStarts++;
                return route.fulfill({json: {pipeline_id: 'live', camera_group_id: `group${this.groups}`, resolved_config: route.request().postDataJSON().realtimeConfig}});
            }
            if (pathname.endsWith('/close/all')) { await this.close(); return route.fulfill({json: true}); }
            return route.fulfill({json: null});
        });
        await this.page.goto('http://camera-panel.test/');
        await this.load();
    }

    async load(): Promise<void> {
        for (const {path: file, text} of (await bundle).outputFiles) {
            if (file.endsWith('.css')) await this.page.addStyleTag({content: text});
            else await this.page.addScriptTag({content: text, type: 'module'});
        }
        await expect(this.page.getByRole('checkbox', {name: 'Use camera 2'})).toBeVisible();
    }

    /** The group is gone, as after "Close all cameras" or when the server loses it. */
    async close(): Promise<void> { this.running = null; await this.report(); }

    async report(extra: object = {}): Promise<void> {
        const id = `group${this.groups}`;
        const camera_groups = this.running ? {[id]: {id, backend: 'python', alive: true, paused: false, recording_in_progress: false, cameras: {}, configs: this.running, ...extra}} : {};
        await this.page.evaluate(groups => (window as any).reportState({camera_groups: groups, realtime_pipelines: []}), camera_groups);
    }

    private async apply(configs: Configs, answer: (response: {json: unknown; status?: number}) => Promise<void>): Promise<void> {
        this.applied.push(configs);
        await new Promise(resolve => setTimeout(resolve, this.delayMs));
        if (this.refusal !== null) { const detail = this.refusal; this.refusal = null; return answer({status: 422, json: {detail}}); }
        const shape = (all: Configs) => JSON.stringify(Object.keys(all).sort().map(id => [id, all[id].resolution]));
        if (!this.running || shape(this.running) !== shape(configs)) this.groups++;
        this.running = Object.fromEntries(Object.entries(configs).map(([id, config]) => [id, config.exposure_mode === 'RECOMMEND' ? {...config, exposure_mode: 'MANUAL', exposure: -9} : config]));
        await answer({json: {group_id: `group${this.groups}`, camera_configs: this.running}});
        await this.report();
    }
}

const bundle = build({
    stdin: {resolveDir: path.resolve('.'), loader: 'tsx', contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {Provider} from 'react-redux';
        import {MemoryRouter} from 'react-router-dom';
        import './src/index.css';
        import {store} from './src/store';
        import {ServerContext} from './src/services/server/server-context';
        import {measureLight} from './src/services/server/server-helpers/image-light';
        import {ImageLightStore} from './src/services/server/server-helpers/image-light-store';
        import {CameraPanel} from './src/components/camera-panel/CameraPanel';
        import {RecordingCompleteDialog} from './src/components/control-panels/recording-info-panel/RecordingCompleteDialog';
        import {serverStateReceived, wsConnectionChanged} from './src/store/slices/connection/connection-slice';
        import {realtimeStartsWithCamerasSet} from './src/store/slices/realtime';
        import {stopRecording} from './src/store/slices/recording/recording-thunks';
        const imageLight = new ImageLightStore();
        const server = {isConnected: true, imageLight, setLightMeasured: enabled => { window.isLightMeasured = enabled; if (!enabled) imageLight.clear(); }};
        window.reportState = state => store.dispatch(serverStateReceived({server_pid: 1, state}));
        window.finishRecording = () => {
            const stats = {median: 1, mean: 1, std: 0, min: 1, max: 1};
            store.dispatch(stopRecording.fulfilled({recording_name: 'trial-1', recording_path: '/recordings/trial-1', number_of_cameras: 2, number_of_frames: 60, total_duration_sec: 2,
                mean_framerate: 30, mean_inter_camera_sync_ms: 1, framerate_stats: stats, frame_duration_stats: stats, inter_camera_grab_range_ms_stats: stats}, 'stop', undefined));
        };
        window.shine = (cameraId, brightness) => imageLight.receive(cameraId, measureLight(new Uint8Array(64 * 48 * 4).fill(brightness), 64, 48));
        window.startRealtimeWithCameras = starts => store.dispatch(realtimeStartsWithCamerasSet(starts));
        store.dispatch(realtimeStartsWithCamerasSet(false));
        store.dispatch(wsConnectionChanged(true));
        createRoot(document.getElementById('root')).render(<Provider store={store}><ServerContext.Provider value={server}>
            <input aria-label="Name of the recording"/><div id="side" style={{width: 460}}><CameraPanel/></div>
            <MemoryRouter><RecordingCompleteDialog/></MemoryRouter>
        </ServerContext.Provider></Provider>);
    `},
    bundle: true, write: false, outdir: 'camera-panel-test', format: 'esm', jsx: 'automatic', alias: {'@': path.resolve('src')},
    external: ['/images/*', '../images/*', '../assets/icons/import-icon.svg'], loader: Object.fromEntries(['.webp', '.svg', '.png', '.woff', '.woff2', '.ttf'].map(end => [end, 'dataurl' as const]).concat([['.yaml', 'text' as const]])),
});

let server: StandInServer;
const button = (page: Page, name: string) => page.getByRole('button', {name, exact: true});
const exposures = (page: Page) => page.locator('.camera-group .camera-row .exposure-value').evaluateAll(all => all.map(value => value.firstChild!.textContent));
const rotations = (page: Page) => page.locator('.camera-group .camera-rotation-value').evaluateAll(all => all.map(value => value.firstChild!.textContent));
const connect = async (page: Page) => {
    await page.getByRole('checkbox', {name: 'Use camera 2'}).click();
    await button(page, 'Connect').click();
    await expect(button(page, 'Darker, all cameras')).toBeEnabled();
};

/** In a window of 800 px, the smallest there is, the panel gets 182 px. */
const expectToFit = async (page: Page) => {
    for (let width = 180; width <= 645; width += 15) {
        const outside = await page.evaluate(async width => {
            document.getElementById('side')!.style.width = `${width}px`;
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const {left, right} = document.querySelector('.camera-panel')!.getBoundingClientRect();
            return [...document.querySelectorAll('.camera-panel *')].filter(item => item.getBoundingClientRect().right > right || item.getBoundingClientRect().left < left).map(item => item.className);
        }, width);
        expect(outside, `at ${width} px`).toEqual([]);
    }
};

test.beforeEach(async ({page}) => {
    page.on('pageerror', error => { throw error; });
    server = new StandInServer(page);
    await server.open();
});

// The server may still be reporting when a test is over.
test.afterEach(({page}) => page.unrouteAll({behavior: 'ignoreErrors'}));

test('Connect in the sidebar starts real-time processing too, when that is chosen', async ({page}) => {
    await connect(page);
    expect(server.realtimeStarts).toBe(0);
    await server.close();
    await page.evaluate(() => (window as any).startRealtimeWithCameras(true));
    await button(page, 'Connect').click();
    await expect.poll(() => server.realtimeStarts).toBe(1);
    expect(server.applied.length).toBe(2);
});

test('several clicks on the group become one request for all its cameras', async ({page}) => {
    await connect(page);
    for (let i = 0; i < 3; i++) await button(page, 'Darker, all cameras').click();
    await expect.poll(() => exposures(page)).toEqual(['−10', '−10']);
    await expect.poll(() => server.applied.length).toBe(2);
    expect(Object.values(server.applied[1]).map(config => config.exposure)).toEqual([-10, -10]);
});

test('after a refused change the panel shows what runs, and the next click works as always', async ({page}) => {
    await connect(page);
    server.refusal = 'The camera does not answer';
    await button(page, 'Darker, camera 0').click();
    await expect.poll(() => exposures(page)).toEqual(['−8', '−7']);
    await expect.poll(() => exposures(page)).toEqual(['−7', '−7']);
    await button(page, 'Darker, camera 0').click();
    await expect.poll(() => server.applied.length).toBe(3);
    await expect.poll(() => exposures(page)).toEqual(['−8', '−7']);
    await page.waitForTimeout(600);
    expect(await exposures(page)).toEqual(['−8', '−7']);
});

test('a group that is gone gives its cameras back, and connects again with the same button', async ({page}) => {
    await connect(page);
    await server.close();
    await expect(page.locator('.camera-group')).toHaveCount(0);
    await expect(page.locator('.camera-available .camera-row')).toHaveCount(3);
    server.refusal = 'Camera 1 is used by another program';
    await button(page, 'Connect').click();
    await expect.poll(() => server.applied.length).toBe(2);
    await expect(button(page, 'Connect')).toBeEnabled();
    await button(page, 'Connect').click();
    await expect(page.locator('.camera-group .camera-row')).toHaveCount(2);
});

test('another camera joins with "Update group", at the frame rate of the group', async ({page}) => {
    await connect(page);
    await page.getByLabel('Frame rate of the group').selectOption('15');
    await expect.poll(() => server.applied.length).toBe(2);
    await page.getByRole('checkbox', {name: 'Use camera 2'}).click();
    await expect(page.locator('.camera-group > footer')).toHaveText('1 camera to add. The cameras restart.Update group');
    server.delayMs = 300;
    await button(page, 'Update group').click();
    await expect(page.locator('.camera-group > footer')).toHaveText('Restarting the cameras…');
    await expect(page.locator('.camera-group .camera-row')).toHaveCount(3);
    expect(Object.values(server.applied.at(-1)!).map(config => config.framerate)).toEqual([15, 15, 15]);
    await expect(page.locator('.camera-group > footer')).toHaveCount(0);
});

test('Recommend keeps what the server chose, and nothing can be sent in between', async ({page}) => {
    await connect(page);
    server.delayMs = 500;
    await button(page, 'Recommend exposure for camera 1').click();
    await expect(button(page, 'Recommend exposure for camera 1')).toHaveAttribute('aria-busy', 'true');
    for (const name of ['Recommend exposure for all cameras', 'Darker, camera 0']) await expect(button(page, name)).toBeDisabled();
    await expect.poll(() => exposures(page)).toEqual(['−7', '−9']);
    await expect(button(page, 'Recommend exposure for all cameras')).toBeEnabled();
});

test('a number picks a camera for the next keys, and Esc goes back to all', async ({page}) => {
    await connect(page);
    await page.keyboard.press('1');
    await expect(page.locator('.camera-row.is-picked')).toHaveCount(1);
    await page.keyboard.press('-');
    await expect.poll(() => exposures(page)).toEqual(['−7', '−8']);
    await page.keyboard.press('Escape');
    await expect(page.locator('.camera-row.is-picked')).toHaveCount(0);
    await page.keyboard.press('+');
    await expect.poll(() => exposures(page)).toEqual(['−6', '−7']);
    await page.keyboard.press('Digit0');
    await page.keyboard.press('Shift+Digit1');
    await expect(page.locator('.camera-row.is-picked')).toHaveCount(2);
});

test('keys that belong to something else change no camera', async ({page}) => {
    await connect(page);
    const before = await exposures(page);
    await page.getByLabel('Name of the recording').focus();
    await page.keyboard.type('trial-1 am');
    await page.getByLabel('Name of the recording').blur();
    await page.keyboard.press('Control+-');
    for (const dialog of ['role="dialog" aria-modal="true"', 'class="pos-fixed inset-0 bg-surface-overlay"']) {
        await page.evaluate(dialog => document.body.insertAdjacentHTML('beforeend', `<div id="dialog" ${dialog}>A dialog</div>`), dialog);
        await page.keyboard.press('-');
        expect(await exposures(page), dialog).toEqual(before);
        await page.evaluate(() => document.getElementById('dialog')!.remove());
    }
    await page.evaluate(() => (window as any).finishRecording());
    await expect(page.getByText('Recording Complete!')).toBeVisible();
    await page.keyboard.press('-');
    expect(await exposures(page), 'Recording Complete!').toEqual(before);
    await expect(page.locator('.camera-row.is-picked')).toHaveCount(0);
    await button(page, 'Close').first().click();
    await page.keyboard.press('-');
    await expect.poll(() => exposures(page)).not.toEqual(before);
});

test('a list that has the focus shows it', async ({page}) => {
    await connect(page);
    await page.keyboard.press('Tab');
    for (const name of ['Frame rate of the group', 'Set exposure, camera 0', 'Resolution of camera 0', 'Set rotation, camera 0']) {
        await page.getByLabel(name, {exact: true}).focus();
        expect(await page.getByLabel(name, {exact: true}).evaluate(list => getComputedStyle(list.parentElement!).outlineStyle), name).toBe('solid');
    }
});

test('the keys are for the cameras also when a list of the panel was used last', async ({page}) => {
    await connect(page);
    await page.getByLabel('Set rotation, camera 0', {exact: true}).focus();
    // 180° begins with the number of a camera, and 90° with one that no camera has.
    const before = await rotations(page);
    for (const key of ['9', '1', '-']) await page.keyboard.press(key);
    await expect.poll(() => exposures(page)).toEqual(['−7', '−8']);
    expect(await rotations(page)).toEqual(before);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => rotations(page)).not.toEqual(before);
});

test('on Auto, a click anywhere on the other half goes back to Manual', async ({page}) => {
    await connect(page);
    const exposure = page.getByRole('group', {name: 'Exposure of camera 0'});
    for (const name of ['Darker', 'Brighter']) {
        await exposure.getByRole('button', {name: 'Auto'}).click();
        await expect(exposure).toHaveClass(/is-auto/);
        await exposure.getByRole('button', {name}).click({force: true});
        await expect(exposure, name).toHaveClass(/is-manual/);
    }
    expect(await exposures(page)).toEqual(['−7', '−7']);
});

test('the pause button stays where it was clicked, however narrow the side panel is', async ({page}) => {
    await connect(page);
    for (let width = 180; width <= 460; width += 9) {
        await page.evaluate(width => { document.getElementById('side')!.style.width = `${width}px`; }, width);
        await server.report();
        const running = await button(page, 'Pause streaming').boundingBox();
        await server.report({paused: true});
        await expect(page.getByText('Paused', {exact: true})).toBeVisible();
        expect(await button(page, 'Resume streaming').boundingBox(), `at ${width} px`).toEqual(running);
    }
});

test('while recording, the keys that change the images do nothing, and the one for real-time processing works', async ({page}) => {
    await connect(page);
    const before = await exposures(page), realtime = button(page, 'Real-time processing of camera 0');
    await server.report({recording_in_progress: true});
    await expect(button(page, 'Darker, camera 0')).toBeDisabled();
    for (const key of ['-', 'a', 'r', 't']) await page.keyboard.press(key);
    await expect(realtime).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('l');
    await expect(realtime).toHaveAttribute('aria-pressed', 'false');
    expect(await exposures(page)).toEqual(before);
    await page.waitForTimeout(500);
    expect(server.applied.length, 'only the request that connected them').toBe(1);
});

test('both sections stay as they were left', async ({page}) => {
    await connect(page);
    await button(page, 'Camera group').click();
    await button(page, 'Available cameras').click();
    await expect(page.locator('.camera-row')).toHaveCount(0);
    await expect(page.locator('.camera-group-summary')).toHaveText('2 cameras21280×720');
    await expect.poll(() => page.evaluate(() => localStorage.getItem('freemocap:cameraPanel.view'))).toContain('"groupOpen":false');
    await page.reload();
    for (const {path: file, text} of (await bundle).outputFiles) if (file.endsWith('.js')) await page.addScriptTag({content: text, type: 'module'});
    await expect(button(page, 'Available cameras')).toHaveAttribute('aria-expanded', 'false');
});

test('the images are measured only while their histograms are seen', async ({page}) => {
    const isMeasured = () => page.evaluate(() => Boolean((window as any).isLightMeasured));
    await connect(page);
    expect(await isMeasured()).toBe(false);
    await page.getByRole('switch', {name: 'Histogram'}).click();
    await expect.poll(isMeasured).toBe(true);
    await page.evaluate(() => { (window as any).shine('usb0', 90); (window as any).shine('usb1', 255); });
    await expect(page.locator('.light-histogram path')).toHaveCount(2);
    await expect(page.locator('.light-histogram rect'), 'only the overexposed image is marked').toHaveCount(1);
    await button(page, 'Camera group').click();
    await expect.poll(isMeasured).toBe(false);
    await page.getByRole('switch', {name: 'Histogram'}).click();
    await page.getByRole('switch', {name: 'Histogram'}).click();
    await expect.poll(isMeasured).toBe(true);
    await expect(page.locator('.light-histogram path'), 'nothing is left of the earlier measurement').toHaveCount(0);
    await server.close();
    await expect.poll(isMeasured).toBe(false);
});

test('everything fits into the side panel, and the rows stay where they are when a layer is switched on', async ({page}) => {
    await connect(page);
    const heights = () => page.locator('.camera-row').evaluateAll(rows => rows.map(row => Math.round(row.getBoundingClientRect().height)));
    const before = await heights();
    for (const name of ['Histogram', 'Details']) await page.getByRole('switch', {name}).click();
    expect(await heights()).toEqual(before);
    await expectToFit(page);
});

test('before connecting, too, everything fits into the side panel, with the list open or closed', async ({page}) => {
    await expectToFit(page);
    await button(page, 'Available cameras').click();
    await expectToFit(page);
});
