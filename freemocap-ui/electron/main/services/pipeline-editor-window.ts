import path from 'node:path';
import {BrowserWindow, shell} from 'electron';
import {APP_ENVIRONMENT} from '../index';
import {APP_PATHS} from '../app-paths';
import {WindowManager} from './window-manager';

let editorWindow: BrowserWindow | null = null;

/** Open the pipeline editor page in its own window, or focus the one already open. */
export function openPipelineEditorWindow(): void {
    if (editorWindow && !editorWindow.isDestroyed()) {
        if (editorWindow.isMinimized()) editorWindow.restore();
        editorWindow.focus();
        return;
    }
    const window = new BrowserWindow({
        title: 'Pipeline editor',
        icon: APP_PATHS.FREEMOCAP_ICON_PATH,
        // A child window closes with the main window, so the app still quits when the main window closes.
        parent: WindowManager.getMainWindow() ?? undefined,
        width: 1400,
        height: 860,
        minWidth: 900,
        minHeight: 560,
        // The page needs no preload: it reaches the server over HTTP like the main window.
        webPreferences: {contextIsolation: true, nodeIntegration: false, sandbox: true},
        show: false,
    });
    editorWindow = window;
    window.on('closed', () => { editorWindow = null; });
    window.once('ready-to-show', () => window.show());
    window.webContents.setWindowOpenHandler(({url}) => {
        if (url.startsWith('http:') || url.startsWith('https:')) {
            shell.openExternal(url).catch(error => console.error('Failed to open external link:', error));
        }
        return {action: 'deny'};
    });
    // The editor never navigates; a file dropped outside the canvas would otherwise replace the page.
    window.webContents.on('will-navigate', event => event.preventDefault());

    if (APP_ENVIRONMENT.IS_DEV && APP_ENVIRONMENT.VITE_DEV_SERVER_URL) {
        window.loadURL(new URL('pipeline-editor.html', APP_ENVIRONMENT.VITE_DEV_SERVER_URL).href);
    } else {
        window.loadFile(path.join(path.dirname(APP_PATHS.RENDERER_HTML), 'pipeline-editor.html'));
    }
}
