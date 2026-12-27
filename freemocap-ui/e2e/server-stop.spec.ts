import {test, expect, type Page} from '@playwright/test';
import {build} from 'esbuild';
import path from 'node:path';

test.use({channel: process.env.PLAYWRIGHT_CHANNEL});

async function mountPanel(page: Page, electron: boolean, owned: boolean, port = 54329, autoLaunch = false,
                          more: Record<string, unknown> = {}): Promise<void> {
    await page.setContent('<div id="root"></div>');
    await page.evaluate(({electron, owned, port, more}) => {
        Object.assign(window, {panelTest: {electron, owned, port, ipcStops: 0, ipcStarts: 0, ...more}});
    }, {electron, owned, port, more});
    const bundle = await build({
        stdin: {resolveDir: path.resolve('.'), loader: 'tsx', contents: `
            import React from 'react';
            import {createRoot} from 'react-dom/client';
            import {ServerConnectionStatus} from './src/components/control-panels/server-connection/ServerConnectionStatus';
            const root = createRoot(document.getElementById('root')!);
            root.render(<ServerConnectionStatus key="open" />);
            (window as any).panelTest.collapse = () => root.render(<ServerConnectionStatus key="collapsed" compact />);
        `},
        bundle: true, write: false, format: 'esm', alias: {'@': path.resolve('src')},
        define: {'import.meta.env.DEV': String(!autoLaunch)},
        plugins: [{name: 'panel-boundaries', setup(builder) {
            builder.onResolve({filter: /^(react-i18next|@\/services|@\/services\/server\/ServerContextProvider|@\/store(?:\/.*)?)$/},
                args => ({path: args.path, namespace: 'panel-stub'}));
            builder.onLoad({filter: /.*/, namespace: 'panel-stub'}, args => {
                if (args.path === 'react-i18next') return {loader: 'ts', contents: `
                    const t = (key) => ({connected: 'Connected', stopServer: 'Stop server', launchServer: 'Launch server'}[key] ?? key);
                    export const useTranslation = () => ({t});
                `};
                if (args.path.startsWith('@/store')) return {loader: 'ts', contents: `
                    export const selectServerPid = () => 1234;
                    export const useAppSelector = () => 1234;
                    export const useAppDispatch = () => () => {};
                    export const serverStartErrorCleared = () => ({});
                    export const serverStartErrorReceived = () => ({});
                `};
                return {loader: 'ts', resolveDir: path.resolve('.'), contents: `
                    import {useReducer} from 'react';
                    import {serverUrls} from './src/constants/server-urls';
                    export {serverUrls};
                    const controls = window.panelTest;
                    const api = {pythonServer: {
                        isRunning: {query: async () => controls.owned},
                        getProcessInfo: {query: async () => controls.owned ? {pid: 1234, killed: false} : null},
                        getExecutablePath: {query: async () => controls.runningExe ?? null},
                        getExecutableCandidates: {query: async () => controls.candidates ?? []},
                        stop: {mutate: async () => {controls.ipcStops++;}},
                        start: {mutate: async () => {controls.ipcStarts++;}},
                    }};
                    export const useElectronIPC = () => ({isElectron: controls.electron, api: controls.electron ? api : null});
                    const connection = {isConnected: true, isFailed: false, connectedCameraIds: [],
                        connect() {}, disconnect() {}, updateServerConnection() {
                            serverUrls.setHost('127.0.0.1'); serverUrls.setPort(controls.port);
                        }};
                    export const useServer = () => {
                        const [, refresh] = useReducer((count: number) => count + 1, 0);
                        controls.disconnect = () => { connection.isConnected = false; refresh(); };
                        return {...connection};
                    };
                `};
            });
        }}],
    });
    await page.addScriptTag({content: bundle.outputFiles[0].text, type: 'module'});
    await page.getByRole('button', {name: 'Connected', exact: true}).click();
}

for (const mode of [
    {name: 'Electron-owned backend', electron: true, owned: true},
    {name: 'externally launched backend in Electron', electron: true, owned: false},
    {name: 'externally launched backend in browser', electron: false, owned: false},
]) {
    test(`Stop server requests HTTP shutdown for ${mode.name}`, async ({page}) => {
        const requests: string[] = [];
        await page.route('http://127.0.0.1:54329/shutdown', async route => {
            requests.push(route.request().method());
            await route.fulfill({json: {status: 'shutdown_initiated'}, headers: {'access-control-allow-origin': '*'}});
        });
        await mountPanel(page, mode.electron, mode.owned);
        const button = page.getByRole('button', {name: 'Stop server', exact: true}).first();
        await expect(button).toBeEnabled();
        await button.click();
        await expect.poll(() => requests).toEqual(['POST']);
        expect(await page.evaluate(() => (window as any).panelTest.ipcStops)).toBe(0);
        await expect(page.getByRole('status')).toContainText('Shutdown requested');
    });
}

test('HTTP shutdown failure stays visible and permits retry in browser', async ({page}) => {
    let attempts = 0;
    await page.route('http://127.0.0.1:54329/shutdown', async route => {
        attempts++;
        await route.fulfill({status: attempts === 1 ? 503 : 200,
            json: {status: 'shutdown_initiated'}, headers: {'access-control-allow-origin': '*'}});
    });
    await mountPanel(page, false, false);
    const button = page.getByRole('button', {name: 'Stop server', exact: true}).first();
    await button.click();
    await expect(page.getByRole('alert')).toContainText('503');
    await expect(button).toBeEnabled();
    await button.click();
    await expect(page.getByRole('status')).toContainText('Shutdown requested');
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(attempts).toBe(2);
});

test('pending shutdown disables both buttons and never falls back to killing a process', async ({page}) => {
    let requests = 0;
    let releaseRequest!: () => void;
    const pending = new Promise<void>(resolve => {releaseRequest = resolve;});
    await page.route('http://127.0.0.1:54329/shutdown', async route => {
        requests++;
        await pending;
        await route.abort('failed');
    });
    await mountPanel(page, true, true);
    const buttons = page.getByRole('button', {name: 'Stop server', exact: true});
    await buttons.first().click();
    await expect(buttons.first()).toBeDisabled();
    await expect(buttons.last()).toBeDisabled();
    releaseRequest();
    await expect(page.getByRole('alert')).toContainText('Stop failed:');
    await expect(buttons.first()).toBeEnabled();
    expect(requests).toBe(1);
    expect(await page.evaluate(() => (window as any).panelTest.ipcStops)).toBe(0);
});

for (const mode of [
    {name: 'Electron-owned backend', electron: true, owned: true},
    {name: 'externally launched backend in Electron', electron: true, owned: false},
    {name: 'externally launched backend in browser', electron: false, owned: false},
]) {
    test(`Reset server requests an HTTP reset for ${mode.name}`, async ({page}) => {
        const requests: string[] = [];
        await page.route('http://127.0.0.1:54329/reset', async route => {
            requests.push(route.request().method());
            await route.fulfill({status: 202, json: {status: 'reset_initiated'}, headers: {'access-control-allow-origin': '*'}});
        });
        await mountPanel(page, mode.electron, mode.owned);
        const button = page.getByRole('button', {name: 'Reset server', exact: true});
        await expect(button).toBeEnabled();
        await button.click();
        await expect.poll(() => requests).toEqual(['POST']);
        await expect(page.getByRole('status')).toContainText('Reset requested');
        expect(await page.evaluate(() => (window as any).panelTest.ipcStops)).toBe(0);
        if (!mode.electron) return;
        const appSection = page.getByRole('button', {name: 'Reset', exact: true});
        await expect(appSection).toBeEnabled();
        await appSection.click();
        await expect.poll(() => requests).toEqual(['POST', 'POST']);
        expect(await page.evaluate(() => (window as any).panelTest.ipcStops)).toBe(0);
    });
}

test('a server launched by the app is relaunched when it no longer answers a reset', async ({page}) => {
    await page.route('http://127.0.0.1:54329/reset', route => route.abort('failed'));
    await mountPanel(page, true, true);
    await page.getByRole('button', {name: 'Reset server', exact: true}).click();
    await expect.poll(() => page.evaluate(() => (window as any).panelTest.ipcStarts)).toBe(1);
    expect(await page.evaluate(() => (window as any).panelTest.ipcStops)).toBe(1);
    await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a failed reset of any other server stays visible and starts nothing', async ({page}) => {
    await page.route('http://127.0.0.1:54329/reset', route => route.fulfill({status: 409,
        json: {detail: 'under a debugger'}, headers: {'access-control-allow-origin': '*'}}));
    await mountPanel(page, true, false);
    const button = page.getByRole('button', {name: 'Reset server', exact: true});
    await button.click();
    await expect(page.getByRole('alert')).toContainText('Reset failed: HTTP 409');
    await expect(button).toBeEnabled();
    expect(await page.evaluate(() => (window as any).panelTest.ipcStarts)).toBe(0);
});

test('the automatic launcher starts nothing while another server resets', async ({page}) => {
    await page.route('http://127.0.0.1:54329/reset', route => route.fulfill({status: 202,
        json: {status: 'reset_initiated'}, headers: {'access-control-allow-origin': '*'}}));
    await page.route('http://panel.test/', route => route.fulfill({contentType: 'text/html', body: ''}));
    await page.goto('http://panel.test/');
    await mountPanel(page, true, false, 54329, true);
    await page.getByRole('button', {name: 'Reset server', exact: true}).click();
    await expect(page.getByRole('status')).toContainText('Reset requested');
    await page.evaluate(() => (window as any).panelTest.disconnect());
    await expect(page.getByText('Not connected', {exact: true})).toBeVisible();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as any).panelTest.ipcStarts)).toBe(0);
    await page.evaluate(() => (window as any).panelTest.collapse());
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as any).panelTest.ipcStarts)).toBe(0);
});

test('a reset launches the executable that was chosen since', async ({page}) => {
    let requests = 0;
    await page.route('http://127.0.0.1:54329/reset', route => { requests++; return route.abort('failed'); });
    await mountPanel(page, true, true, 54329, false, {runningExe: 'C:/old/freemocap_server.exe',
        candidates: [{name: 'new', path: 'C:/new/freemocap_server.exe', description: '', isValid: true}]});
    await expect(page.getByText('C:/new/freemocap_server.exe')).toBeVisible();
    await page.getByRole('button', {name: 'Reset', exact: true}).click();
    await expect.poll(() => page.evaluate(() => (window as any).panelTest.ipcStarts)).toBe(1);
    expect(requests).toBe(0);
});

test('a failed reset on another computer does not touch the server of this app', async ({page}) => {
    await page.route('http://127.0.0.1:54329/reset', route => route.abort('failed'));
    await page.route('http://panel.test/', route => route.fulfill({contentType: 'text/html', body: ''}));
    await page.goto('http://panel.test/');
    await page.evaluate(() => localStorage.setItem('freemocap:serverHost', JSON.stringify('10.0.0.5')));
    await mountPanel(page, true, true);
    await page.getByRole('button', {name: 'Reset server', exact: true}).click();
    await expect(page.getByRole('alert')).toContainText('Reset failed:');
    expect(await page.evaluate(() => (window as any).panelTest.ipcStops)).toBe(0);
});

// Explicit opt-in: this test stops the backend at the supplied port.
// Use an isolated test-managed server, never a shared user session.
if (process.env.FREEMOCAP_SHUTDOWN_TEST_PORT) {
    test('real external backend exits after the panel requests shutdown', async ({page, request}) => {
        const port = Number(process.env.FREEMOCAP_SHUTDOWN_TEST_PORT);
        const baseUrl = `http://127.0.0.1:${port}`;
        expect((await request.get(`${baseUrl}/health`)).ok()).toBe(true);
        await page.goto(`${baseUrl}/docs`);
        await mountPanel(page, false, false, port);
        await page.getByRole('button', {name: 'Stop server', exact: true}).click();
        await expect(page.getByRole('status')).toContainText('Shutdown requested');
        await expect.poll(async () => {
            try { return (await request.get(`${baseUrl}/health`, {timeout: 1000})).ok(); }
            catch { return false; }
        }, {timeout: 15000}).toBe(false);
    });
}
