import React from 'react';
import ReactDOM from 'react-dom/client';
import {DEFAULT_HOST, DEFAULT_PORT, serverUrls} from '@/constants/server-urls';
import {loadFromStorage, STORAGE_KEYS} from '@/components/control-panels/server-connection/storage';
import PipelineEditor from './PipelineEditor';
import '../index.css';

// The main window saves its server address in storage the editor window shares; every request
// builds its client afresh, so an address changed while the editor is open applies to the next one.
const applySavedServer = () => {
    serverUrls.setHost(loadFromStorage(STORAGE_KEYS.SERVER_HOST, DEFAULT_HOST));
    serverUrls.setPort(loadFromStorage(STORAGE_KEYS.SERVER_PORT, DEFAULT_PORT));
};
applySavedServer();
window.addEventListener('storage', event => {
    if (event.key === STORAGE_KEYS.SERVER_HOST || event.key === STORAGE_KEYS.SERVER_PORT) applySavedServer();
});

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
        <PipelineEditor/>
    </React.StrictMode>,
);
