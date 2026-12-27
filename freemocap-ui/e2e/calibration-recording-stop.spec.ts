import {test, expect} from '@playwright/test';
import {build} from 'esbuild';
import path from 'node:path';

test.use({channel: process.env.PLAYWRIGHT_CHANNEL});

test('a calibration recording offers one stop control, and every stop path ends the calibration capture', async ({page}) => {
    test.setTimeout(60000);
    page.on('pageerror', error => {throw error;});
    const posts: string[] = [];
    await page.route('http://localhost:53117/**', async route => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/') return route.fulfill({contentType: 'text/html', body: '<div id="root"></div>'});
        if (route.request().method() === 'POST') {
            posts.push(pathname);
            if (pathname.endsWith('/record/stop')) return route.fulfill({json: []});
            return route.fulfill({json: {success: true, task_id: 'task', recording_id: 'calibration', recording_parent_directory: 'C:/recordings'}});
        }
        return route.fulfill({json: {server_instance_id: '11111111-1111-4111-8111-111111111111', revision: 0, recording_owners: [], tasks: []}});
    });
    await page.goto('http://localhost:53117/');
    const bundle = await build({
        stdin: {resolveDir: path.resolve('.'), loader: 'tsx', contents: `
            import React from 'react';
            import {createRoot} from 'react-dom/client';
            import {Provider} from 'react-redux';
            import {MemoryRouter} from 'react-router-dom';
            import {store} from './src/store/store';
            import {serverStateReceived} from './src/store/slices/connection/connection-slice';
            import {useMenuActions} from './src/hooks/useMenuActions';
            import CalibrationModule from './src/components/pipeline-progress/calibration-progress/calibration-module';
            import {RecordingControlPanel} from './src/components/control-panels/recording-info-panel/RecordingControlPanel';
            window.electronAPI = {onMenuAction: handler => {window.menu = handler; return () => {};}};
            window.observe = recording => store.dispatch(serverStateReceived({server_pid: 1, state: {
                camera_groups: {group: {id: 'group', cameras: {}, recording_in_progress: recording}}, realtime_pipelines: []}}));
            const ignoreToggle = () => {};
            function App() {
                useMenuActions({onToggleSidebar: ignoreToggle});
                return <><CalibrationModule/><RecordingControlPanel/></>;
            }
            createRoot(document.getElementById('root')).render(<Provider store={store}><MemoryRouter initialEntries={['/streaming']}>
                <App/></MemoryRouter></Provider>);
        `},
        external: ['/images/*', '../images/*', '../assets/icons/import-icon.svg'],
        bundle: true, write: false, outdir: 'calibration-recording-stop-bundle', format: 'esm', jsx: 'automatic',
        alias: {'@': path.resolve('src')}, define: {'import.meta.env': '{}'},
        loader: {'.yaml': 'text', '.webp': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl'},
        plugins: [{name: 'external-boundaries', setup(builder) {
            builder.onResolve({filter: /^@\/services$/}, () => ({path: 'services', namespace: 'mock'}));
            builder.onResolve({filter: /^@\/components\/tutorial$/}, () => ({path: 'tutorial', namespace: 'mock'}));
            builder.onLoad({filter: /.*/, namespace: 'mock'}, args => ({loader: 'ts', resolveDir: path.resolve('.'), contents:
                args.path === 'tutorial' ? 'const startTour=()=>{}; export const useTutorial=()=>({startTour});' :
                'export const useElectronIPC=()=>({api:null,isElectron:false}); export const useServer=()=>({connectedCameraIds:["0"],isConnected:true,isFailed:false}); export {serverUrls} from "./src/constants/server-urls";',
            }));
        }}],
    });
    for (const file of bundle.outputFiles) {
        if (file.path.endsWith('.css')) await page.addStyleTag({content: file.text});
        else await page.addScriptTag({content: file.text, type: 'module'});
    }

    const observe = (recording: boolean) => page.evaluate(value => (window as any).observe(value), recording);
    const chooseStopFromMenu = () => page.evaluate(() => (window as any).menu('stop-recording'));
    const recordButton = page.locator('[data-onboarding="recording:start-recording"]');
    const calibrationStop = page.getByRole('button', {name: /^Stop Recording & Calibrate/});
    const startCalibration = async () => {
        await page.getByRole('button', {name: 'Set up calibration', exact: true}).click();
        await page.getByRole('button', {name: 'Record calibration videos', exact: true}).click();
        await observe(true);
        await expect(calibrationStop).toBeVisible();
    };

    await expect(recordButton).toBeVisible();
    await startCalibration();
    await expect(recordButton).toHaveCount(0);
    await calibrationStop.click();
    await observe(false);
    await expect(calibrationStop).toHaveCount(0);
    await expect(recordButton).toBeVisible();

    await startCalibration();
    await chooseStopFromMenu();
    await observe(false);
    await expect(calibrationStop).toHaveCount(0);

    // An ordinary recording keeps its own stop control.
    await observe(true);
    await expect(recordButton).toHaveClass(/record-button-active/);
    await chooseStopFromMenu();
    await expect.poll(() => posts).toEqual([
        '/freemocap/capture/calibration/start', '/freemocap/capture/calibration/stop',
        '/freemocap/capture/calibration/start', '/freemocap/capture/calibration/stop',
        '/skellycam/camera/group/all/record/stop',
    ]);
});
