import {test, expect} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('exposure choices are greyed out only on a camera that cannot be set', async ({page}) => {
    await page.route('https://camera-exposure.test/', route => route.fulfill({
        contentType: 'text/html', body: '<div id="root"></div>',
    }));
    await page.goto('https://camera-exposure.test/');
    const bundle = await build({stdin: {contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {Provider} from 'react-redux';
        import {store} from './src/store';
        import {CameraSettingsModal} from './src/components/control-panels/camera-config-panel/camera-config-tree-view/CameraSettingsModal';
        import {createDefaultCameraConfig} from './src/store/slices/cameras/cameras-types';
        const camera = manualExposure => {
            const config = {...createDefaultCameraConfig('cam', 0, 'Camera'), exposure_mode: 'AUTO'};
            return {id: 'cam', index: 0, name: 'Camera', actualConfig: config, desiredConfig: config,
                hasConfigMismatch: false, connectionStatus: 'connected', selected: true, realtimeEnabled: true,
                deviceInfo: {manualExposure}};
        };
        const root = createRoot(document.getElementById('root'));
        window.show = manualExposure => root.render(<Provider store={store}>
            <CameraSettingsModal key={String(manualExposure)} camera={camera(manualExposure)}
                initialPos={{top: 0, left: 0}} onClose={() => {}}/></Provider>);
    `, resolveDir: resolve('.'), loader: 'tsx'}, bundle: true, write: false, format: 'iife',
        alias: {'@': resolve('src')}, loader: {'.yaml': 'text'},
        define: {'import.meta.env': '{}', 'import.meta.url': '"https://camera-exposure.test/"'}});
    await page.addScriptTag({content: bundle.outputFiles[0].text});
    const reason = page.getByText('This camera only supports automatic exposure.');
    for (const [manualExposure, available] of [[false, false], [true, true], [null, true]] as const) {
        await page.evaluate(value => (window as unknown as {show: (v: boolean | null) => void}).show(value), manualExposure);
        await expect(reason).toHaveCount(available ? 0 : 1);
        await page.getByRole('button', {name: 'Auto', exact: true}).first().click();
        for (const choice of ['Manual', 'Recommend']) {
            const option = page.getByRole('button', {name: choice, exact: true});
            if (available) await expect(option).toBeEnabled(); else await expect(option).toBeDisabled();
        }
    }
});
