import path from 'node:path';
import {BrowserWindow, dialog, shell} from 'electron';
import {APP_ENVIRONMENT} from '../index';
import {APP_PATHS} from '../app-paths';
import {WindowManager} from './window-manager';

let editorWindow: BrowserWindow | null = null;
/** Answers the `closePipelineEditorWindow` call that waits for the user. */
let closeAnswer: ((closed: boolean) => void) | null = null;

/** Close the editor before the app closes. False when the user keeps it open because of unsaved changes. */
export function closePipelineEditorWindow(): Promise<boolean> {
    if (!editorWindow || editorWindow.isDestroyed()) return Promise.resolve(true);
    closeAnswer?.(false);
    return new Promise(resolve => {
        closeAnswer = resolve;
        editorWindow!.close();
    });
}

/** Open the pipeline editor page in its own window, or focus the one already open. */
export function openPipelineEditorWindow(): void {
    if (editorWindow && !editorWindow.isDestroyed()) {
        if (editorWindow.isMinimized()) editorWindow.restore();
        editorWindow.focus();
        return;
    }
    const parent = WindowManager.getMainWindow() ?? undefined;
    const window = new BrowserWindow({
        title: 'Pipeline editor',
        icon: APP_PATHS.FREEMOCAP_ICON_PATH,
        // A child window closes with the main window, so the app still quits when the main window closes.
        parent,
        width: 1400,
        height: 860,
        minWidth: 900,
        minHeight: 560,
        // The page needs no preload: it reaches the server over HTTP like the main window.
        webPreferences: {contextIsolation: true, nodeIntegration: false, sandbox: true},
        show: false,
    });
    editorWindow = window;
    // Closing the main window destroys this window without its `beforeunload`, so the question must come first.
    const closeFirst = async (event: Electron.Event) => {
        event.preventDefault();
        if (await closePipelineEditorWindow()) parent?.close();
    };
    parent?.on('close', closeFirst);
    window.on('closed', () => {
        editorWindow = null;
        if (parent && !parent.isDestroyed()) parent.off('close', closeFirst);
        closeAnswer?.(true);
        closeAnswer = null;
    });
    // The page asks for this when it has unsaved changes; Electron shows no dialog by itself.
    window.webContents.on('will-prevent-unload', event => {
        const discard = dialog.showMessageBoxSync(window, {type: 'warning', title: 'Pipeline editor', message: 'Discard the unsaved changes of this pipeline?',
            buttons: ['Discard changes', 'Keep editing'], defaultId: 1, cancelId: 1, noLink: true}) === 0;
        if (discard) {event.preventDefault(); return;}
        closeAnswer?.(false);
        closeAnswer = null;
    });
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
