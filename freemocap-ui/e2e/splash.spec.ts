import {test, expect, type Locator, type Page} from '@playwright/test';
import {build} from 'esbuild';
import path from 'node:path';

test.use({channel: process.env.PLAYWRIGHT_CHANNEL || undefined, viewport: {width: 1400, height: 900}});
test.describe.configure({timeout: 60_000});

const recording = (name: string, changed: string, extra: object = {}) => ({name, path: `C:\\study\\${name}`, video_count: 3, total_size_bytes: 1, created_timestamp: changed, total_frames: 1108,
    duration_seconds: 36.9, fps: 30, status: null, layout_validation: null, status_summary: {blender_export_ready: false, has_blend_file: false, has_annotated_videos: false, has_calibration_toml: false, stages_complete: 0, stages_total: 4}, ...extra});
const RECORDINGS = [recording('jump', '2026-12-20T10:00:00', {video_count: 1, duration_seconds: null}), recording('walk', '2026-12-28T10:00:00')];
const CAMERA = {camera_id: 'usb0', index: 0, name: 'USB Camera', usb_version: 'USB 3', supported_modes: [{width: 1280, height: 720, framerates: [30]}]};

interface Setup {
    recordings?: unknown[];
    isServerThere?: boolean;
    /** What checking for an update answers. */
    update?: object;
    /** The folder or the files picked in the dialogs of the system. */
    picked?: unknown;
}

/** The production app runs, with its store, styles and routes. Only the images, the 3D view and the console are left out.
 *  No request leaves the page: an app that runs on this computer would act on it. */
class App {
    readonly requests: {path: string; body: any}[] = [];
    constructor(readonly page: Page) {}

    async open({recordings = RECORDINGS, isServerThere = true, update = {available: false, version: '2.0.0', currentVersion: '2.0.0'}, picked = null}: Setup = {}): Promise<this> {
        const {page} = this;
        page.on('pageerror', error => { throw error; });
        await page.addInitScript(({update, picked}) => {
            const answers: Record<string, unknown> = {'app.getVersion': '2.0.0', 'app.checkForUpdate': update, 'telemetry.getEnabled': true, 'telemetry.setEnabled': true,
                'fileSystem.selectDirectory': picked, 'fileSystem.selectVideoFiles': picked, 'fileSystem.getBaseDataFolder': 'C:\\data',
                'pythonServer.isRunning': false, 'pythonServer.getExecutableCandidates': []};
            const none = () => () => undefined;
            const asked: [string, unknown][] = [];
            Object.assign(window, {asked, electronAPI: {baseDataFolder: 'C:\\data', invoke: async (path: string, input: unknown) => { asked.push([path, input]); return {json: answers[path] ?? null}; },
                onMenuAction: (choose: (action: string) => void) => { (window as any).chooseInMenu = choose; return () => undefined; },
                sendMenuLabels: (sent: unknown) => { (window as any).menu = sent; }, onUpdateAvailable: none, onDownloadProgress: none, onUpdateDownloaded: none, onUpdateError: none}});
            window.open = url => { asked.push(['open', String(url)]); return null; };
        }, {update, picked});
        await page.route('**/*', route => {
            const request = route.request(), {pathname} = new URL(request.url());
            if (pathname === '/') return route.fulfill({contentType: 'text/html', body: '<!doctype html><div id="root"></div>'});
            this.requests.push({path: pathname, body: request.postDataJSON?.()});
            if (pathname === '/freemocap/recordings') return route.fulfill({json: recordings});
            if (pathname.endsWith('/camera/detect')) return route.fulfill({json: {cameras: [CAMERA]}});
            if (pathname.endsWith('/group/apply')) return route.fulfill({json: {group_id: 'group', camera_configs: request.postDataJSON().camera_configs}});
            if (pathname.endsWith('/realtime/apply')) return route.fulfill({json: {pipeline_id: 'live', camera_group_id: 'group', resolved_config: request.postDataJSON().realtimeConfig}});
            if (pathname.endsWith('/microphone/detect')) return route.fulfill({json: {microphones: {}}});
            if (pathname.endsWith('/tasks')) return route.fulfill({json: {server_instance_id: '10000000-0000-4000-8000-000000000000', revision: 1, recording_owners: [], tasks: []}});
            if (pathname.endsWith('/check-sync')) return route.fulfill({json: {synchronized: true, videos: [], detail: null}});
            if (pathname.endsWith('/ffmpeg/detect')) return route.fulfill({json: {found: true, ffmpeg_path: 'ffmpeg', ffprobe_path: 'ffprobe', message: null}});
            if (pathname.includes('/playback/')) return route.fulfill({json: {recording_id: 'walk', manifest: null, errors: [], media: [], videos: {preferred_source: 'raw', sources: {}}}});
            return route.fulfill({json: null});
        });
        await page.goto('http://splash.test/');
        for (const {path: file, text} of (await bundle).outputFiles) {
            if (file.endsWith('.css')) await page.addStyleTag({content: text});
            else await page.addScriptTag({content: text, type: 'module'});
        }
        if (isServerThere) await this.serverStarts();
        return this;
    }

    serverStarts(): Promise<void> { return this.page.evaluate(() => (window as any).serverStarts()); }
    serverStops(): Promise<void> { return this.page.evaluate(() => (window as any).serverStops()); }
    chooseInMenu(action: string): Promise<void> { return this.page.evaluate(action => (window as any).chooseInMenu(action), action); }
    get splash() { return this.page.getByRole('dialog', {name: 'Welcome to FreeMoCap'}); }
    entry(name: string | RegExp) { return this.splash.getByRole('button', {name}); }
    asked(): Promise<[string, unknown][]> { return this.page.evaluate(() => (window as any).asked); }
    /** The folder and name of the recording that Playback shows. */
    opened(): Promise<string[]> { return this.page.evaluate(() => (window as any).activeRecording()); }
    sent(...ends: string[]): string[] { return this.requests.map(({path}) => path).filter(path => ends.some(end => path.endsWith(end))); }
}

const bundle = build({
    stdin: {resolveDir: path.resolve('.'), loader: 'tsx', contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {Provider} from 'react-redux';
        import './src/index.css';
        import './src/i18n/i18n';
        import {store} from './src/store';
        import {AppContent} from './src/app/AppContent';
        import {ServerContext} from './src/services/server/server-context';
        import {serverDisconnected, serverStartErrorReceived, serverStateReceived, wsConnectionChanged} from './src/store/slices/connection/connection-slice';
        const nothing = () => () => undefined;
        const server = {isConnected: true, isFailed: false, connectedCameraIds: [], connect() {}, disconnect() {}, updateServerConnection() {}, setBoardView() {}, setLightMeasured() {},
            imageLight: {subscribe: nothing, get() {}}};
        window.serverStarts = () => { store.dispatch(wsConnectionChanged(true)); store.dispatch(serverStateReceived({server_pid: 1, state: {camera_groups: {}, realtime_pipelines: []}})); };
        window.serverStops = () => { store.dispatch(serverDisconnected()); };
        window.serverFails = reason => { store.dispatch(serverStartErrorReceived(reason)); };
        window.activeRecording = () => { const {baseDirectory, recordingName} = store.getState().activeRecording; return [baseDirectory, recordingName]; };
        createRoot(document.getElementById('root')).render(<Provider store={store}><ServerContext.Provider value={server}><AppContent/></ServerContext.Provider></Provider>);
    `},
    bundle: true, write: false, outdir: 'splash-test', format: 'esm', jsx: 'automatic', alias: {'@': path.resolve('src')}, define: {'import.meta.env': '{"DEV": true}'},
    external: ['/images/*', '../assets/icons/import-icon.svg'], loader: Object.fromEntries(['.webp', '.svg', '.png', '.woff', '.woff2', '.ttf'].map(end => [end, 'dataurl' as const]).concat([['.yaml', 'text' as const]])),
    plugins: [{name: 'leaves', setup(builder) {
        builder.onResolve({filter: /(CameraViewsGrid|ThreeJsCanvas|BottomPanelContent)$/}, args => ({path: args.path, namespace: 'leaf'}));
        builder.onLoad({filter: /.*/, namespace: 'leaf'}, () => ({loader: 'tsx', resolveDir: path.resolve('.'), contents: 'const Leaf = () => <div/>; export {Leaf as CameraViewsGrid, Leaf as ThreeJsCanvas}; export default Leaf;'}));
    }}],
});

test.afterEach(({page}) => page.unrouteAll({behavior: 'ignoreErrors'}));

/** The remark that a machine translated it stands beside the language and covers nothing. */
async function expectRemarkBesideLanguage(place: Locator): Promise<void> {
    const language = (await place.getByRole('button', {name: 'Deutsch'}).boundingBox())!, remark = (await place.getByRole('link', {name: 'KI-Übersetzung'}).boundingBox())!;
    expect(remark.x).toBeGreaterThanOrEqual(language.x + language.width);
    expect(Math.abs(remark.y + remark.height / 2 - language.y - language.height / 2)).toBeLessThan(3);
}

test('it opens with the app, and Esc or a click beside it closes it, but not a click inside', async ({page}) => {
    const app = await new App(page).open();
    await expect(app.splash).toBeVisible();
    await app.splash.getByRole('heading', {name: 'FreeMoCap'}).click();
    await expect(app.splash).toBeVisible();
    await page.mouse.click(20, 450);
    await expect(app.splash).toHaveCount(0);
    await page.getByRole('button', {name: 'Home'}).click();
    await expect(app.splash).toBeVisible();
    await page.mouse.move(700, 450);
    await page.keyboard.press('Escape');
    await expect(app.splash).toHaveCount(0);
    await page.waitForTimeout(200);
    await expect(page.getByRole('tooltip', {name: 'Home'}), 'the focus is back on the button, whose tooltip would stay').toBeHidden();
});

test('nothing behind it can be reached while it is open', async ({page}) => {
    const app = await new App(page).open();
    await expect(app.splash).toBeVisible();
    for (let i = 0; i < 25; i++) {
        await page.keyboard.press('Tab');
        expect(await page.evaluate(() => document.activeElement === document.body || document.querySelector('dialog')!.contains(document.activeElement))).toBe(true);
    }
});

test('"Don’t show again" lasts until Settings bring it back, and the Help menu opens it anyway', async ({page, context}) => {
    const app = await new App(page).open();
    await app.splash.getByRole('checkbox', {name: 'Don’t show again'}).check();
    const second = await new App(await context.newPage()).open();
    await expect(second.page.getByRole('button', {name: 'Home'})).toBeVisible();
    await expect(second.splash).toHaveCount(0);
    await second.chooseInMenu('show-splash');
    await expect(second.splash.getByRole('checkbox', {name: 'Don’t show again'})).toBeChecked();
    await second.chooseInMenu('navigate-settings');
    await second.page.getByRole('checkbox', {name: 'Show splash screen when FreeMoCap opens'}).check();
    const third = await new App(await context.newPage()).open();
    await expect(third.splash).toBeVisible();
});

test('it does not stay over what is chosen in the menu', async ({page}) => {
    const app = await new App(page).open();
    await expect(app.splash).toBeVisible();
    await app.chooseInMenu('navigate-settings');
    await expect(app.splash).toHaveCount(0);
    await page.locator('.settings-modal').getByRole('button', {name: 'Close', exact: true}).last().click({timeout: 3000});
    await app.chooseInMenu('show-splash');
    await expect(app.splash).toBeVisible();
    await app.chooseInMenu('start-tutorial');
    await expect(app.splash).toHaveCount(0);
    await expect(page.getByText('This tour walks through the main workflow')).toBeVisible();
});

test('Enter connects the cameras and starts real-time processing on them', async ({page}) => {
    const app = await new App(page).open();
    await expect(app.splash).toBeVisible();
    await expect.poll(() => app.sent('/detect').length).toBeGreaterThan(0);
    await page.keyboard.press('Enter');
    await expect(app.splash).toHaveCount(0);
    await expect.poll(() => app.sent('/apply')).toEqual(['/skellycam/camera/group/apply', '/freemocap/realtime/apply']);
});

test('with cameras connected, connecting is not highlighted any more and only leads to them', async ({page}) => {
    const app = await new App(page).open();
    await app.entry('Connect Cameras').click();
    await expect.poll(() => app.sent('/apply')).toHaveLength(2);
    await page.getByRole('button', {name: 'Home'}).click();
    await expect(app.entry('Connect Cameras')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await app.entry('Connect Cameras').click();
    await expect(app.splash).toHaveCount(0);
    expect(app.sent('/apply')).toHaveLength(2);
});

test('Connect Cameras waits for a server that is still starting, and closing takes it back', async ({page}) => {
    const app = await new App(page).open({isServerThere: false});
    await app.entry('Connect Cameras').click();
    await expect(app.entry('Connecting…')).toHaveAttribute('aria-busy', 'true');
    await page.keyboard.press('Escape');
    await app.serverStarts();
    await page.waitForTimeout(300);
    expect(app.sent('/apply')).toEqual([]);
});

test('once that server is there, the cameras are connected without another click', async ({page}) => {
    const app = await new App(page).open({isServerThere: false});
    await app.entry('Connect Cameras').click();
    expect(app.sent('/apply')).toEqual([]);
    await app.serverStarts();
    await expect(app.splash).toHaveCount(0);
    await expect.poll(() => app.sent('/group/apply').length).toBe(1);
});

test('if that server does not start, it makes way for the reason', async ({page}) => {
    const app = await new App(page).open({isServerThere: false});
    await app.entry('Connect Cameras').click();
    await page.evaluate(() => (window as any).serverFails('Start failed: no executable'));
    await expect(app.splash).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveText('Server: Start failed: no executable');
    expect(app.sent('/apply')).toEqual([]);
    // It can be opened all the same, and then asks for the cameras without waiting.
    await page.getByRole('button', {name: 'Home'}).click();
    await app.entry('Connect Cameras').click();
    await expect(app.splash).toHaveCount(0);
    await expect.poll(() => app.sent('/group/apply').length).toBe(1);
});

test('the recordings worked on last are there, and one opens in Playback', async ({page}) => {
    const app = await new App(page).open();
    await expect(app.splash.getByRole('region', {name: 'Recent'}).getByRole('button')).toHaveText([/^walk3 cameras\s+0:37$/, /^jump1 camera\s*$/, 'All recordings…']);
    await app.entry(/^walk/).click();
    await expect(app.splash).toHaveCount(0);
    await expect(page).toHaveURL(/#\/playback$/);
    expect(await app.opened()).toEqual(['C:/study', 'walk']);
});

test('they are listed as soon as the server is there, and not again when it was only gone for a moment', async ({page}) => {
    const app = await new App(page).open({isServerThere: false});
    await page.keyboard.press('Escape');
    expect(app.sent('/recordings')).toEqual([]);
    await app.serverStarts();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('freemocap:recentRecordings'))).toContain('walk');
    await app.serverStops();
    await app.serverStarts();
    await page.waitForTimeout(300);
    expect(app.sent('/recordings')).toHaveLength(1);
});

test('they are remembered for the next start, when the server takes a while', async ({page, context}) => {
    const app = await new App(page).open();
    await expect(app.entry(/^walk/)).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('freemocap:recentRecordings'))).toContain('walk');
    const next = await new App(await context.newPage()).open({isServerThere: false});
    await expect(next.entry(/^walk/)).toBeVisible();
});

test('Open Recording… opens the folder that is picked, and stays when none is', async ({page, context}) => {
    const app = await new App(page).open();
    await app.entry('Open Recording…').click();
    await expect.poll(async () => (await app.asked()).map(([path]) => path)).toContain('fileSystem.selectDirectory');
    await expect(app.splash).toBeVisible();
    const second = await new App(await context.newPage()).open({picked: 'D:\\old\\run 2'});
    await second.entry('Open Recording…').click();
    await expect(second.page).toHaveURL(/#\/playback$/);
    expect(await second.opened()).toEqual(['D:/old', 'run 2']);
});

test('the File menu opens a recording the same way', async ({page}) => {
    const app = await new App(page).open({picked: 'D:\\old\\run 2'});
    await app.chooseInMenu('open-recording-folder');
    await expect(page).toHaveURL(/#\/playback$/);
    expect(await app.opened()).toEqual(['D:/old', 'run 2']);
});

test('Import Videos… opens the import, which can synchronize them', async ({page}) => {
    const app = await new App(page).open({picked: ['C:\\phone\\a.mp4', 'C:\\phone\\b.mp4']});
    await expect(app.entry(/^walk/)).toBeVisible();
    expect(app.sent('/ffmpeg/detect'), 'looking for it before the server is there would fail for good').toEqual([]);
    await app.entry('Import Videos…').click();
    await expect(app.splash).toHaveCount(0);
    await expect(page.getByText('Import Videos', {exact: true})).toBeVisible();
    await expect(page.getByText(/pre-synchronized/)).toHaveCount(0);
    await page.getByText('Choose Video Files...').click();
    await expect(page.getByText('Synchronize videos on import')).toBeVisible();
});

test('Take the Tour starts it', async ({page}) => {
    const app = await new App(page).open();
    await app.entry('Take the Tour').click();
    await expect(app.splash).toHaveCount(0);
    await expect(page.getByText('This tour walks through the main workflow')).toBeVisible();
});

test('it says which version this is, and claims to be up to date only when that was checked', async ({page, context}) => {
    const app = await new App(page).open();
    await expect(app.splash.getByText('v2.0.0', {exact: true})).toBeVisible();
    await expect(app.entry('Up to date')).toBeVisible();
    const offline = await new App(await context.newPage()).open({update: {available: false, error: 'offline'}});
    await expect(offline.entry('Check for Updates')).toBeVisible();
    await offline.entry('Check for Updates').click();
    await expect(offline.entry('Update check failed')).toHaveAttribute('title', 'offline');
    const old = await new App(await context.newPage()).open({update: {available: true, version: '2.1.0', currentVersion: '2.0.0'}});
    await old.entry('Update available').click();
    expect(await old.asked()).toContainEqual(['open', 'https://freemocap.org/download.html']);
});

test('without recordings, language and usage pings are in their place', async ({page}) => {
    const app = await new App(page).open({recordings: []});
    const setup = app.splash.getByRole('region', {name: 'Quick Setup'});
    await setup.getByRole('checkbox', {name: 'Anonymous usage pings'}).uncheck();
    expect(await app.asked()).toContainEqual(['telemetry.setEnabled', {enabled: false}]);
    await setup.getByRole('button', {name: 'English'}).click();
    // Playwright refuses this click if the splash cuts the list off.
    await setup.getByRole('button', {name: /^Deutsch/}).click({timeout: 3000});
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expectRemarkBesideLanguage(page.locator('dialog'));
});

test('the language can be changed in Settings as well', async ({page}) => {
    await (await new App(page).open()).chooseInMenu('navigate-settings');
    await page.locator('.settings-modal').getByRole('button', {name: 'English'}).click({timeout: 3000});
    await page.locator('.settings-modal').getByRole('button', {name: /^Deutsch/}).click({timeout: 3000});
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expectRemarkBesideLanguage(page.locator('.settings-modal'));
});

test('the notice is there with its link, and the links lead out of the app', async ({page}) => {
    const app = await new App(page).open();
    await expect(app.splash).toContainText('For research, education, and art. Not cleared by the FDA for clinical diagnosis or treatment.');
    for (const name of ['Join our journey to FDA 510(k) clearance', 'Documentation', 'Discord', 'Report a Bug']) await app.entry(name).click();
    expect((await app.asked()).filter(([path]) => path === 'open').map(([, url]) => url)).toEqual(['https://github.com/freemocap/freemocap_foundation/issues/32',
        'https://docs.freemocap.org/freemocap', 'https://discord.gg/SgdnzbHDTG', 'https://github.com/freemocap/freemocap/issues/new']);
});

test('in a language that is read from the right, the name still stands beside the picture', async ({page}) => {
    const app = await new App(page).open({recordings: []});
    // By its element: the names of the splash itself are translated.
    const name = page.locator('dialog h1'), before = await name.boundingBox();
    await app.entry('English').click();
    await app.splash.getByRole('button', {name: /^العربية/}).click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    expect((await name.boundingBox())!.x).toBe(before!.x);
});

test('it fits into the smallest window', async ({page}) => {
    // A window of 800 × 600, without its frame and menu bar.
    await page.setViewportSize({width: 784, height: 540});
    const app = await new App(page).open();
    const box = (await app.splash.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(784);
    expect(box.y).toBeGreaterThanOrEqual(0); expect(box.y + box.height).toBeLessThanOrEqual(540);
    await app.entry('Join our journey to FDA 510(k) clearance').click({timeout: 3000});
});
