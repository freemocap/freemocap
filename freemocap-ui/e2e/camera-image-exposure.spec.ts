import {test, expect, type Page} from '@playwright/test';
import {build} from 'esbuild';
import path from 'node:path';

test.use({channel: process.env.PLAYWRIGHT_CHANNEL || undefined});
test.describe.configure({timeout: 60_000});

const bundle = build({
    stdin: {resolveDir: path.resolve('.'), loader: 'tsx', contents: `
        import {createRoot} from 'react-dom/client';
        import {Provider} from 'react-redux';
        import './src/index.css';
        import {store} from './src/store';
        import {useAppSelector} from './src/store/hooks';
        import {ServerContext} from './src/services/server/server-context';
        import {CameraViewWithOverlay} from './src/components/camera-views/CameraViewWithOverlay';
        import {selectAutoApply} from './src/store/slices/cameras/cameras-selectors';
        import {createDefaultCameraConfig} from './src/store/slices/cameras/cameras-types';
        import {serverStateReceived} from './src/store/slices/connection/connection-slice';
        window.reportGroup = isRecording => store.dispatch(serverStateReceived({server_pid: 1, state: {realtime_pipelines: [], camera_groups: {group1: {id: 'group1', backend: 'python',
            alive: true, paused: false, recording_in_progress: isRecording, cameras: {}, configs: {usb0: createDefaultCameraConfig('usb0', 0, 'USB Camera')}}}}}));
        window.reportGroup(false);
        const server = {setCanvasForCamera() {}, getFps: () => null, getServerFps: () => null};
        const Image = () => <CameraViewWithOverlay cameraIndex={0} cameraId="usb0" isAutoApply={useAppSelector(selectAutoApply)} color="gray"/>;
        createRoot(document.getElementById('root')).render(<Provider store={store}><ServerContext.Provider value={server}>
            <div style={{height: 600}}><Image/></div>
        </ServerContext.Provider></Provider>);
    `},
    bundle: true, write: false, outdir: 'camera-image-test', format: 'esm', jsx: 'automatic', alias: {'@': path.resolve('src')},
    external: ['/images/*', '../images/*', '../assets/icons/import-icon.svg'], loader: Object.fromEntries(['.webp', '.svg', '.png', '.woff', '.woff2', '.ttf'].map(end => [end, 'dataurl' as const]).concat([['.yaml', 'text' as const]])),
});

let applied: Record<string, any>[];
const button = (page: Page, name: string) => page.getByRole('button', {name, exact: true});

test.beforeEach(async ({page}) => {
    applied = [];
    // No request leaves the page: an app that runs on this computer would act on it.
    await page.route('**/*', async route => {
        const {pathname} = new URL(route.request().url());
        if (pathname === '/') return route.fulfill({contentType: 'text/html', body: '<!doctype html><div id="root"></div>'});
        if (!pathname.endsWith('/group/apply')) return route.fulfill({json: null});
        const config = route.request().postDataJSON().camera_configs.usb0;
        applied.push(config);
        const isRecommended = config.exposure_mode === 'RECOMMEND';
        return route.fulfill({json: {group_id: 'group1', camera_configs: {usb0: isRecommended ? {...config, exposure_mode: 'MANUAL', exposure: -11} : config}}});
    });
    await page.goto('http://camera-image.test/');
    for (const {path: file, text} of (await bundle).outputFiles) {
        if (file.endsWith('.css')) await page.addStyleTag({content: text});
        else await page.addScriptTag({content: text, type: 'module'});
    }
    await page.getByTitle('Open settings').click();
    await expect(button(page, 'Manual')).toBeVisible();
});

test('the settings on an image set its exposure, and have the server recommend one', async ({page}) => {
    await expect(button(page, 'Manual')).toHaveAttribute('aria-pressed', 'true');
    await button(page, 'Darker, camera 0').click();
    await expect.poll(() => applied.at(-1)?.exposure).toBe(-8);
    await button(page, 'Auto').click();
    await expect.poll(() => applied.at(-1)?.exposure_mode).toBe('AUTO');
    await button(page, 'Manual').click();
    await expect.poll(() => applied.at(-1)).toMatchObject({exposure_mode: 'MANUAL', exposure: -8});
    await button(page, 'Recommend exposure for camera 0').click();
    await expect.poll(() => applied.at(-1)?.exposure_mode).toBe('RECOMMEND');
    await expect(page.locator('.exposure-value')).toContainText('−11');
    await expect(button(page, 'Manual')).toHaveAttribute('aria-pressed', 'true');
});

test('while recording, nothing on an image can be set, and what waited is not sent', async ({page}) => {
    await page.getByText('Auto-apply').click();
    await button(page, 'Darker, camera 0').click();
    await page.evaluate(() => (window as any).reportGroup(true));
    for (const name of ['90°', 'Auto', 'Brighter, camera 0', 'Recommend exposure for camera 0', 'Apply']) await expect(button(page, name)).toBeDisabled();
    await page.getByText('Auto-apply').click({force: true});
    await page.waitForTimeout(500);
    expect(applied).toEqual([]);
    await page.evaluate(() => (window as any).reportGroup(false));
    await button(page, 'Apply').click();
    await expect.poll(() => applied.map(({exposure}) => exposure)).toEqual([-8]);
});
