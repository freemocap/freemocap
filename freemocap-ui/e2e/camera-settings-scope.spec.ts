import {test, expect} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test.beforeEach(async ({page}, testInfo) => {
    const platform = testInfo.title.includes('off macOS') ? 'Win32' : 'MacIntel';
    await page.addInitScript(value => Object.defineProperty(navigator, 'platform', {get: () => value}), platform);
    await page.route('https://camera-scope.test/', route => route.fulfill({
        contentType: 'text/html', body: '<div id="root"></div>',
    }));
    await page.goto('https://camera-scope.test/');
    const bundle = await build({stdin: {contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {Provider, useSelector} from 'react-redux';
        import {store} from './src/store';
        import {serverStateReceived} from './src/store/slices/connection/connection-slice';
        import {CameraSettingsModal} from './src/components/control-panels/camera-config-panel/camera-config-tree-view/CameraSettingsModal';
        import {createDefaultCameraConfig} from './src/store/slices/cameras/cameras-types';
        const config = (id, index) => ({...createDefaultCameraConfig(id, index, id), rotation: 2, exposure: -9});
        store.dispatch({type: 'cameras/autoApplyToggled'});
        store.dispatch(serverStateReceived({server_pid: 1, state: {camera_groups: {group: {id: 'group', backend: 'python',
            configs: {one: config('one', 0), two: config('two', 1)}, cameras: {}, alive: true,
            recording_in_progress: false, paused: false}}, realtime_pipelines: []}}));
        window.cameras = () => store.getState().cameras;
        const App = () => {
            const camera = useSelector(state => state.cameras.cameras.find(item => item.id === 'one'));
            return <CameraSettingsModal camera={camera} initialPos={{top: 0, left: 0}} onClose={() => {}}/>;
        };
        createRoot(document.getElementById('root')).render(<Provider store={store}><App/></Provider>);
    `, resolveDir: resolve('.'), loader: 'tsx'}, bundle: true, write: false, format: 'iife',
        alias: {'@': resolve('src')}, loader: {'.yaml': 'text'},
        define: {'import.meta.env': '{}', 'import.meta.url': '"https://camera-scope.test/"'}});
    await page.addScriptTag({content: bundle.outputFiles[0].text});
});

const cameras = (page: import('@playwright/test').Page) => page.evaluate(() => (window as any).cameras());
const settings = (state: any, id: string) => {
    const {rotation, exposure} = state.cameras.find((camera: any) => camera.id === id).desiredConfig;
    return {rotation, exposure};
};

test('reset changes only the camera whose settings are open', async ({page}) => {
    const reset = page.getByRole('button', {name: 'Reset this camera to default settings'});
    await reset.hover();
    await expect(page.locator('.tooltip-surface', {hasText: 'Reset this camera to default settings'})).toBeVisible();
    await reset.click();
    const state = await cameras(page);
    expect(settings(state, 'one')).toEqual({rotation: -1, exposure: -7});
    expect(settings(state, 'two')).toEqual({rotation: 2, exposure: -9});
});

test('changing one setting does not resend the others', async ({page}) => {
    await page.getByText('180', {exact: false}).first().click();
    expect((await cameras(page)).unsentEdits).toEqual({one: {rotation: 1}});
});

test('exposure goes up to -4 on a Mac and suggests brighter lighting only while hovered there', async ({page}) => {
    const hint = page.locator('.tooltip-surface', {hasText: 'High exposure increases motion blur.'});
    const field = page.getByRole('spinbutton', {name: 'Exposure'});
    const more = page.getByRole('button', {name: 'Increase Exposure'});
    await field.fill('-5');
    await field.press('Enter');
    await more.hover();
    await expect(hint).toBeHidden();
    await more.click();
    await expect(field).toHaveValue('-4');
    await expect(more).toBeDisabled();
    await expect(hint).toBeVisible();
    await expect(hint).toHaveText('High exposure increases motion blur. Consider using brighter lighting instead.');
    await page.mouse.move(700, 600);
    await expect(hint).toBeHidden();
    await field.click();
    await expect(hint).toBeVisible();
    await page.getByRole('button', {name: 'Decrease Exposure'}).click();
    await expect(hint).toBeHidden();
});

test('exposure still stops at -5 off macOS', async ({page}) => {
    const field = page.getByRole('spinbutton', {name: 'Exposure'});
    await field.fill('-5');
    await field.press('Enter');
    await expect(field).toHaveValue('-5');
    await expect(page.getByRole('button', {name: 'Increase Exposure'})).toBeDisabled();
});
