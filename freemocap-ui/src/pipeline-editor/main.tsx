import React from 'react';
import ReactDOM from 'react-dom/client';
import PipelineEditor from './PipelineEditor';
import '../index.css';

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
        <PipelineEditor/>
    </React.StrictMode>,
);
