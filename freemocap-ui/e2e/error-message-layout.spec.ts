import {test, expect, type Page} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test.use({channel: process.env.PLAYWRIGHT_CHANNEL || undefined});

const FAILED_JOB = {
    task_id: 'job', revision: 1, task_type: 'mocap', status: 'failed', cameras: [],
    recording: {base_directory: '/r', recording_name: 'walk', full_path: '/r/walk'},
    progress: {phase: 'failed', progress_fraction: null, detail: 'Out of memory'},
    created_at: '2026-12-27T00:00:00Z', updated_at: '2026-12-27T00:01:00Z',
};

// The production layout, pages, toolbars, messages, store and stylesheets run. Only the sidebar, the console, the camera
// grid and the WebGL canvas are replaced.
async function open(page: Page, path: string, tasks: unknown[] = []): Promise<void> {
    page.on('pageerror', error => {throw error;});
    await page.route('**/*', route => route.fulfill({contentType: 'text/html', body: '<div id="root"></div>'}));
    await page.route('**/freemocap/tasks', route => route.fulfill({json: {
        server_instance_id: '10000000-0000-4000-8000-000000000000', revision: 1, recording_owners: [], tasks}}));
    await page.route('**/playback/bundle**', route => route.fulfill({json: {
        recording_id: 'walk', manifest: null, errors: [], media: [], videos: {preferred_source: 'raw', sources: {}}}}));
    await page.setViewportSize({width: 1280, height: 800});
    await page.goto('https://error-message.test/');
    const bundle = await build({stdin: {contents: `
        import React from 'react'; import {createRoot} from 'react-dom/client'; import {Provider} from 'react-redux';
        import {MemoryRouter} from 'react-router-dom';
        import './src/index.css';
        import {store} from './src/store/store';
        import {calibrationErrorReceived} from './src/store/slices/calibration/calibration-slice';
        import {activeRecordingSet} from './src/store/slices/active-recording/active-recording-slice';
        import {ServerContext} from './src/services/server/server-context';
        import {BasePanelLayout} from './src/layout/BasePanelLayout';
        import {BaseContentRouter} from './src/layout/content/BaseContentRouter';
        import {TutorialProvider} from './src/components/tutorial';
        window.fail = message => store.dispatch(calibrationErrorReceived(message));
        store.dispatch(activeRecordingSet({recordingName: 'walk', baseDirectory: '/r', origin: 'browsed'}));
        createRoot(document.getElementById('root')).render(<Provider store={store}>
            <ServerContext.Provider value={{connectedCameraIds: [], isConnected: true, isFailed: false}}>
                <MemoryRouter initialEntries={[${JSON.stringify(path)}]}><TutorialProvider>
                    <BasePanelLayout><BaseContentRouter/></BasePanelLayout>
                </TutorialProvider></MemoryRouter>
            </ServerContext.Provider></Provider>);
    `, resolveDir: resolve('.'), loader: 'tsx'}, bundle: true, write: false, outdir: 'error-message-bundle', format: 'esm',
        loader: {'.yaml': 'text', '.svg': 'dataurl', '.png': 'dataurl', '.webp': 'dataurl', '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl'},
        alias: {'@': resolve('src')}, define: {'import.meta.env': '{}'},
        external: ['/images/*', '/fonts/*', '../images/splashmodal_art.webp', '../assets/icons/import-icon.svg'],
        plugins: [{name: 'render-leaves', setup(builder) {
            builder.onResolve({filter: /(CameraViewsGrid|ThreeJsCanvas|SidePanelContent|BottomPanelContent)$/},
                args => ({path: args.path, namespace: 'fixture-leaf'}));
            builder.onLoad({filter: /.*/, namespace: 'fixture-leaf'}, () => ({loader: 'tsx', resolveDir: resolve('.'), contents: `
                import React from 'react';
                const Leaf = () => <div/>;
                export {Leaf as CameraViewsGrid, Leaf as ThreeJsCanvas, Leaf as SidePanelContent};
                export default Leaf;`}));
        }}]});
    for (const output of bundle.outputFiles.filter(output => output.path.endsWith('.css'))) await page.addStyleTag({content: output.text});
    for (const output of bundle.outputFiles.filter(output => !output.path.endsWith('.css'))) await page.addScriptTag({content: output.text, type: 'module'});
}

const button = (page: Page, name: string) => page.getByRole('button', {name, exact: true});

/** Playwright refuses this click when something else would get it. */
const canBeClicked = async (page: Page, ...names: string[]): Promise<void> => {
    for (const name of names) await button(page, name).click({trial: true, timeout: 2000});
};

const GRID = 'Grid settings', CLOSE_GRID = 'Close settings';

for (const [path, names] of [
    ['/streaming', ['Real-time processing', 'Processing settings', GRID]],
    ['/playback', [GRID]],
] as const) {
    test(`an error message moves and covers none of the buttons above ${path}`, async ({page}) => {
        await open(page, path);
        await expect(button(page, GRID)).toBeVisible();
        const places = () => Promise.all(names.map(name => button(page, name).boundingBox()));
        const before = await places();
        await page.evaluate(() => (window as any).fail('Could not start 1 camera.\nAnother app uses it.'));
        await expect(page.getByRole('alert')).toContainText('Another app uses it.');
        expect(await places()).toEqual(before);
        await canBeClicked(page, ...names, 'Dismiss Calibration error');
        await button(page, GRID).click();
        await page.getByText('Vertical', {exact: true}).click({timeout: 2000});
        await canBeClicked(page, CLOSE_GRID);
    });
}

test('the message of a failed job above a recording covers none of them either', async ({page}) => {
    await open(page, '/playback', [FAILED_JOB]);
    await expect(page.getByRole('alert')).toContainText('Out of memory');
    await canBeClicked(page, GRID, 'Dismiss processing error');
    await button(page, GRID).click();
    await page.getByText('Vertical', {exact: true}).click({timeout: 2000});
});
