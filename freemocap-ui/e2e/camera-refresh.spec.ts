import {test, expect, Page} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

async function showCameras(page: Page, platform: string) {
    await page.addInitScript(value => Object.defineProperty(navigator, 'platform', {get: () => value}), platform);
    await page.route('https://camera-refresh.test/', route => route.fulfill({
        contentType: 'text/html', body: '<div id="root"></div>',
    }));
    await page.goto('https://camera-refresh.test/');
    const bundle = await build({stdin: {contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {Provider, useSelector} from 'react-redux';
        import './src/i18n';
        import './src/index.css';
        import {store} from './src/store';
        import {serverStateReceived} from './src/store/slices/connection/connection-slice';
        import {CameraHeaderActions} from './src/components/control-panels/camera-config-panel/camera-config-tree-view/CameraHeaderActions';
        import {CameraTreeItem} from './src/components/control-panels/camera-config-panel/camera-config-tree-view/CameraTreeItem';
        import {createDefaultCameraConfig} from './src/store/slices/cameras/cameras-types';
        const configs = {
            one: {...createDefaultCameraConfig('one', 0, 'one'), exposure_mode: 'AUTO', exposure: -7},
            two: {...createDefaultCameraConfig('two', 1, 'two'), exposure_mode: 'MANUAL', exposure: -6},
        };
        const push = camera_groups => store.dispatch(serverStateReceived({server_pid: 1,
            state: {camera_groups, realtime_pipelines: []}}));
        window.requests = [];
        window.fetch = async (input, init) => {
            const path = new URL(String(input.url ?? input)).pathname;
            window.requests.push(path.split('/camera/')[1]);
            if (path.endsWith('/close/all')) push({});
            if (path.endsWith('/detect')) return new Response(JSON.stringify({cameras: Object.keys(configs).map((id, index) =>
                ({camera_id: id, index, name: id, supported_modes: []}))}));
            if (path.endsWith('/apply')) {
                const sent = JSON.parse(init.body).camera_configs;
                window.modes = Object.values(sent).map(config => config.exposure_mode);
                const applied = Object.fromEntries(Object.entries(sent).map(([id, config]) => [id,
                    config.exposure_mode === 'RECOMMEND' ? {...config, exposure_mode: 'MANUAL', exposure: -5} : config]));
                push({again: {id: 'again', backend: 'python', configs: applied, cameras: {}, alive: true,
                    recording_in_progress: false, paused: false}});
                return new Response(JSON.stringify({camera_configs: applied}));
            }
            return new Response('true');
        };
        push({group: {id: 'group', backend: 'python', configs, cameras: {}, alive: true,
            recording_in_progress: false, paused: false}});
        const App = () => {
            const cameras = useSelector(state => state.cameras.cameras);
            return <><CameraHeaderActions/>{cameras.map(camera => <CameraTreeItem key={camera.id} camera={camera}/>)}</>;
        };
        createRoot(document.getElementById('root')).render(<Provider store={store}><App/></Provider>);
    `, resolveDir: resolve('.'), loader: 'tsx'}, bundle: true, write: false, format: 'iife', outdir: 'out', external: ['/images/*', '/fonts/*', '*.webp'],
        alias: {'@': resolve('src')}, loader: {'.yaml': 'text', '.svg': 'dataurl', '.png': 'dataurl', '.ttf': 'empty', '.woff': 'empty', '.woff2': 'empty', '.otf': 'empty'},
        define: {'import.meta.env': '{}', 'import.meta.url': '"https://camera-refresh.test/"'}});
    for (const file of bundle.outputFiles) {
        if (file.path.endsWith('.css')) await page.addStyleTag({content: file.text});
        else await page.addScriptTag({content: file.text});
    }
}

const requests = (page: Page) => page.evaluate(() => (window as unknown as {requests: string[]}).requests);

test('refresh reconnects streaming cameras on a Mac', async ({page}) => {
    await showCameras(page, 'MacIntel');
    await page.getByRole('button', {name: 'Refresh and reconnect cameras'}).click();
    await expect.poll(() => requests(page)).toEqual(['group/close/all', 'detect', 'group/apply']);
    await expect(page.getByRole('button', {name: 'Refresh and reconnect cameras'})).toBeEnabled();
});

test('refresh only detects cameras off macOS', async ({page}) => {
    await showCameras(page, 'Win32');
    const refresh = page.getByRole('button', {name: 'Detect available cameras'});
    await refresh.click();
    await expect.poll(() => requests(page)).toEqual(['detect']);
    await expect(refresh).toBeEnabled();
    expect(await requests(page)).toEqual(['detect']);
});

test('the camera list names automatic exposure', async ({page}) => {
    await showCameras(page, 'MacIntel');
    await expect(page.getByText('E:A', {exact: true})).toHaveCount(1);
    await expect(page.getByText('E:-6', {exact: true})).toHaveCount(1);
});

test('exposure can be recommended right after a refresh', async ({page}) => {
    await showCameras(page, 'MacIntel');
    await page.getByRole('button', {name: 'Refresh and reconnect cameras'}).click();
    await page.getByRole('button', {name: 'Auto-recommend exposure for all cameras'}).click();
    await expect(page.getByText('E:-5', {exact: true})).toHaveCount(2);
    expect(await page.evaluate(() => (window as unknown as {modes: string[]}).modes)).toEqual(['RECOMMEND', 'RECOMMEND']);
    expect(await requests(page)).toEqual(['group/close/all', 'detect', 'group/apply', 'group/apply']);
});
