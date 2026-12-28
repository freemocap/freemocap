import assert from 'node:assert/strict';
import {test} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {Provider} from 'react-redux';
import {MemoryRouter} from 'react-router-dom';
import {store} from '@/store';
import {calibrationModeClosed, calibrationModeOpened} from '@/store/slices/calibration-mode';
import {taskSnapshotReceived} from '@/store/slices/pipelines/pipelines-slice';
import {TaskRegistrySnapshotSchema} from '@/services/server/transport/message-contract';
import PipelineProgressSnackbar from './PipelineProgressSnackbar';

const markup = () => renderToStaticMarkup(<Provider store={store}><MemoryRouter><PipelineProgressSnackbar/></MemoryRouter></Provider>);
const text = () => markup().replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

let revision = 0;
const jobIs = (status: string, phase: string, progress_fraction: number | null = null) => store.dispatch(taskSnapshotReceived(TaskRegistrySnapshotSchema.parse({
    server_instance_id: '20000000-0000-4000-8000-000000000004', revision: ++revision, recording_owners: [], tasks: [{
        task_id: 'job', revision, task_type: 'calibration', status, cameras: [], operations: [],
        recording: {base_directory: '/r', recording_name: 'walk', full_path: '/r/walk'}, progress: {phase, progress_fraction, detail: ''},
        created_at: '2026-12-27T00:00:00Z', updated_at: '2026-12-27T00:01:00Z'}]})));

test('in the calibration view the progress panel is one line, which says how the job stands', () => {
    store.dispatch(calibrationModeOpened({realtimeWasOn: false}));
    jobIs('running', 'collecting_camera_output', .42);
    assert.match(text(), /^walk 42%/);
    jobIs('running', 'running_solver');
    assert.match(text(), /^walk In progress/);
    assert.match(markup(), /Stop all posthoc jobs/);
    for (const [status, phase, shown] of [['cancelled', 'failed', 'Stopped'], ['failed', 'failed', 'Failed'], ['complete', 'complete', 'Complete 100%']]) {
        jobIs(status, phase);
        assert.ok(text().startsWith(`walk ${shown}`), text());
        assert.doesNotMatch(markup(), /Stop all posthoc jobs/, 'nothing is left to stop');
    }
    store.dispatch(calibrationModeClosed());
    assert.match(text(), /^Pipeline Progress/, 'outside it stays as large as it was');
});
