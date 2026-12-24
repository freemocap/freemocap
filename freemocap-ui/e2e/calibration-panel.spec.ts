import {test, expect, type Page} from '@playwright/test';
import {build} from 'esbuild';
import path from 'node:path';
import {calibrationFixture} from './fixtures/calibration';

test.use({channel: process.env.PLAYWRIGHT_CHANNEL});

const LATEST = '/data/calibrations/last_successful_camera_calibration.toml';
const CHOSEN = '/data/studio_calibration.toml';

async function show(page: Page, route: string): Promise<string[]> {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({width: 900, height: 760});
    await page.route('http://localhost:53117/**', request => {
        const url = new URL(request.request().url());
        if (url.pathname === '/') return request.fulfill({contentType: 'text/html', body: '<div id="root" style="width:370px;margin:20px"></div>'});
        if (url.pathname.endsWith('/calibration/most-recent')) return request.fulfill({json: calibrationFixture(LATEST)});
        if (url.pathname.endsWith('/calibration/content')) return request.fulfill({json: calibrationFixture(url.searchParams.get('path')!)});
        if (url.pathname.endsWith('/calibration/files')) return request.fulfill({json: {recording_path: null}});
        return request.fulfill({json: null});
    });
    await page.goto('http://localhost:53117/');
    const bundle = await build({
        stdin: {resolveDir: path.resolve('.'), loader: 'tsx', contents: `
            import './src/index.css';
            import './src/styles/App.css';
            import React from 'react';
            import {createRoot} from 'react-dom/client';
            import {Provider} from 'react-redux';
            import {MemoryRouter} from 'react-router-dom';
            import {store} from './src/store/store';
            import {calibrationLoadedFromBundle} from './src/store/slices/calibration';
            import Calibration from './src/components/pipeline-progress/calibration-progress/calibration-module';
            import {RecordingPathPanel} from './src/components/control-panels/recording-info-panel/RecordingPathPanel';
            Object.assign(window, {recordings: 0, file: null, calibration: () => store.getState().calibration});
            store.dispatch(calibrationLoadedFromBundle(${JSON.stringify(calibrationFixture(LATEST))}));
            createRoot(document.getElementById('root')!).render(<Provider store={store}><MemoryRouter initialEntries={[${JSON.stringify(route)}]}>
                <Calibration/><div style={{height: 8}}/><RecordingPathPanel/></MemoryRouter></Provider>);
        `},
        external: ['/images/*', '/fonts/*', '../images/*', '../assets/icons/import-icon.svg'],
        bundle: true, write: false, outdir: 'calibration-panel-test', format: 'esm', jsx: 'automatic',
        alias: {'@': path.resolve('src')}, loader: {'.yaml': 'text', '.webp': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty'},
        plugins: [{name: 'boundaries', setup(builder) {
            builder.onResolve({filter: /^@\/services$/}, () => ({path: 'services', namespace: 'mock'}));
            builder.onResolve({filter: /useCalibration$/}, () => ({path: 'calibration', namespace: 'mock'}));
            builder.onResolve({filter: /ImportVideosModal$/}, () => ({path: 'import', namespace: 'mock'}));
            builder.onLoad({filter: /.*/, namespace: 'mock'}, args => ({loader: 'ts', resolveDir: path.resolve('.'), contents:
                args.path === 'services' ? `import {serverUrls} from '@/constants/server-urls'; export {serverUrls};
                    export const useElectronIPC=()=>({api:{fileSystem:{selectTomlFile:{mutate:async()=>window.file}}},isElectron:true});
                    export const useServer=()=>({connectedCameraIds:[],isConnected:true,isFailed:false});` :
                args.path === 'import' ? 'export default function ImportModal(){return null;}' :
                `import {useAppSelector} from '@/store'; export const useCalibration=()=>({config:useAppSelector(state=>state.calibration.config),
                    isLoading:false,isRecording:false,updateCalibrationConfig:()=>{},dispatchStartCalibrationRecording:()=>{window.recordings+=1;}});`,
            }));
        }}],
    });
    for (const file of bundle.outputFiles) {
        if (file.path.endsWith('.css')) await page.addStyleTag({content: file.text});
        else await page.addScriptTag({content: file.text, type: 'module'});
    }
    return errors;
}

const setFile = (page: Page, file: string | null) => page.evaluate(value => {Object.assign(window, {file: value});}, file);

test('the calibration in use is chosen from a menu that never starts a recording', async ({page}, testInfo) => {
    const errors = await show(page, '/streaming');
    const name = page.locator('.calibration-picker-name');
    const change = page.getByRole('button', {name: 'Change', exact: true});
    const menu = page.getByRole('group', {name: 'Choose a calibration'});
    await expect(name).toHaveText('Most recent calibration');
    await expect(page.locator('.cancelcalibrate-icon')).toHaveCount(0);
    const before = await page.locator('.calibration-panel').boundingBox();
    await change.click();
    await expect(menu.getByRole('button')).toHaveText(['Most recent calibration', 'Choose a file…']);
    await expect(menu.locator('[aria-current]')).toHaveText('Most recent calibration');
    expect(await page.locator('.calibration-panel').boundingBox()).toEqual(before);
    await page.screenshot({path: testInfo.outputPath('menu.png')});
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    await change.click();
    await menu.getByRole('button', {name: 'Choose a file…'}).click();
    await expect(menu).toHaveCount(0);
    await expect(name).toHaveText('Most recent calibration');

    await setFile(page, CHOSEN);
    await change.click();
    await menu.getByRole('button', {name: 'Choose a file…'}).click();
    await expect(name).toHaveText('studio_calibration.toml');
    await change.click();
    await expect(menu.locator('[aria-current]')).toHaveText('studio_calibration.toml');
    await menu.getByRole('button', {name: 'Most recent calibration'}).click();
    await expect(name).toHaveText('Most recent calibration');

    expect(await page.evaluate(() => (window as unknown as {recordings: number}).recordings)).toBe(0);
    await page.getByRole('button', {name: 'Record', exact: true}).click();
    expect(await page.evaluate(() => (window as unknown as {recordings: number}).recordings)).toBe(1);

    await page.getByRole('button', {name: 'Board settings', exact: true}).click();
    await expect(page.getByRole('dialog', {name: 'ChArUco board settings'})).toBeVisible();
    expect(errors).toEqual([]);
});

test('playback can clear the calibration and has no recording button', async ({page}) => {
    const errors = await show(page, '/playback');
    await page.getByRole('button', {name: 'Change', exact: true}).click();
    const menu = page.getByRole('group', {name: 'Choose a calibration'});
    await expect(menu.getByRole('button', {name: 'Use recording calibration'})).toBeDisabled();
    await menu.getByRole('button', {name: 'Clear calibration'}).click();
    await expect(page.locator('.calibration-picker-name')).toHaveText('No calibration');
    await expect(page.getByText('Not calibrated', {exact: true})).toBeVisible();
    await expect(page.getByRole('button', {name: 'Record', exact: true})).toHaveCount(0);
    await expect(page.getByRole('button', {name: 'From videos…', exact: true})).toBeVisible();
    expect(errors).toEqual([]);
});

test('every control fits the panel at any width', async ({page}, testInfo) => {
    const errors = await show(page, '/streaming');
    await page.getByText('Reference frame', {exact: true}).click();
    for (const width of [220, 280, 370, 560]) {
        await page.evaluate(value => {document.getElementById('root')!.style.width = value + 'px';}, width);
        const outside = await page.locator('.calibration-panel').evaluate(panel => {
            const box = panel.getBoundingClientRect();
            return [...panel.querySelectorAll('button, p, span, summary')].filter(element => {
                if (element.closest('[popover]')) return false;
                const rect = element.getBoundingClientRect();
                return rect.width > 0 && (rect.left < box.left - 1 || rect.right > box.right + 1);
            }).map(element => element.textContent);
        });
        expect(outside, `at ${width}px`).toEqual([]);
        await page.screenshot({path: testInfo.outputPath(`panel-${width}.png`)});
        if (width >= 280) {
            const label = page.locator('.calibration-panel .setting-row-label');
            expect((await label.boundingBox())!.height, `alignment row at ${width}px`).toBeLessThan(40);
        }
    }
    expect(errors).toEqual([]);
});

test('the recordings folder does not change while nothing is recording', async ({page}) => {
    await show(page, '/streaming');
    const location = page.locator('.recording-location');
    const first = await location.textContent();
    expect(first).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    await page.waitForTimeout(1500);
    await expect(location).toHaveText(first!);
});
