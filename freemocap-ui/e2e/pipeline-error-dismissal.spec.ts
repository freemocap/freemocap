import {test, expect} from '@playwright/test';
import {build} from 'esbuild';
import path from 'node:path';

test.use({channel: process.env.PLAYWRIGHT_CHANNEL});

test('dismissed calibration error does not reappear when another pipeline starts (#947)', async ({page}) => {
    page.on('pageerror', error => {throw error;});
    await page.route('http://localhost:53117/', route => route.fulfill({contentType: 'text/html', body: '<output id="result"></output>'}));
    await page.goto('http://localhost:53117/');

    const bundle = await build({
        stdin: {resolveDir: path.resolve('.'), loader: 'ts', contents: `
            import {store} from './src/store/store';
            import {applyTaskSnapshot} from './src/services/server/task-progress';
            import {calibrationErrorCleared} from './src/store/slices/calibration/calibration-slice';
            import {pipelineDismissed} from './src/store/slices/pipelines/pipelines-slice';

            function assert(value: boolean, message: string): void {
                if (!value) throw new Error(message);
            }

            const server = '10000000-0000-4000-8000-000000000000';
            const rec1 = {base_directory: '/test', recording_name: 'cal_bad', full_path: '/test/cal_bad'};
            const rec2 = {base_directory: '/test', recording_name: 'cal_good', full_path: '/test/cal_good'};
            const failedCal = {
                task_id: 'cal-1', task_type: 'calibration' as const, revision: 1, status: 'failed' as const,
                recording: rec1,
                progress: {phase: 'failed', progress_fraction: 0, detail: 'Not enough ChArUco corners'},
                cameras: [], created_at: '2026-12-19T00:00:00Z', updated_at: '2026-12-19T00:00:01Z',
            };

            // 1. Calibration fails and surfaces its error.
            applyTaskSnapshot({server_instance_id: server, revision: 1, recording_owners: [], tasks: [failedCal]}, store.getState().pipelines, store.dispatch);
            assert(store.getState().calibration.error === 'Not enough ChArUco corners', 'Initial failure did not set calibration error');

            // 2. User dismisses the error banner.
            store.dispatch(calibrationErrorCleared());
            assert(store.getState().calibration.error === null, 'Dismiss did not clear calibration error');

            // 3. Another calibration starts while the old failed task remains in the server snapshot.
            const runningCal = {
                task_id: 'cal-2', task_type: 'calibration' as const, revision: 2, status: 'running' as const,
                recording: rec2,
                progress: {phase: 'collecting_camera_output', progress_fraction: 0.25, detail: 'Collecting observations'},
                cameras: [], created_at: '2026-12-19T00:01:00Z', updated_at: '2026-12-19T00:01:01Z',
            };
            applyTaskSnapshot({server_instance_id: server, revision: 2, recording_owners: [], tasks: [failedCal, runningCal]}, store.getState().pipelines, store.dispatch);
            assert(store.getState().calibration.error === null, 'Dismissed error reappeared when a new calibration started');

            // 4. Subsequent progress updates for the running task also keep the old error gone.
            const runningCal2 = {...runningCal, revision: 3, progress: {phase: 'running_solver', progress_fraction: 0.75, detail: 'Solving'}};
            applyTaskSnapshot({server_instance_id: server, revision: 3, recording_owners: [], tasks: [failedCal, runningCal2]}, store.getState().pipelines, store.dispatch);
            assert(store.getState().calibration.error === null, 'Dismissed error reappeared on subsequent progress update');

            // 5. If the new calibration itself fails, its new error DOES appear.
            const failedCal2 = {...runningCal, revision: 4, status: 'failed' as const, progress: {phase: 'failed', progress_fraction: 0, detail: 'Second run error'}};
            applyTaskSnapshot({server_instance_id: server, revision: 4, recording_owners: [], tasks: [failedCal, failedCal2]}, store.getState().pipelines, store.dispatch);
            assert(store.getState().calibration.error === 'Second run error', 'New failure did not surface its error');

            // 6. Reload/rehydrate with a previously dismissed failed task does not resurrect the error.
            store.dispatch(calibrationErrorCleared());
            store.dispatch(pipelineDismissed('cal-2'));
            const beforeRehydrate = {
                ...store.getState().pipelines,
                activePipelines: {},
                registryRevision: -1,
            };
            applyTaskSnapshot({server_instance_id: server, revision: 4, recording_owners: [], tasks: [failedCal, failedCal2]}, beforeRehydrate, store.dispatch);
            assert(store.getState().calibration.error === null, 'Dismissed failure reappeared after rehydration');

            // 7. Stopping a calibration is not an error.
            const stoppable = {...runningCal, task_id: 'cal-3'};
            applyTaskSnapshot({server_instance_id: server, revision: 5, recording_owners: [], tasks: [stoppable]}, store.getState().pipelines, store.dispatch);
            applyTaskSnapshot({server_instance_id: server, revision: 6, recording_owners: [], tasks: [{...stoppable, status: 'cancelled' as const,
                progress: {phase: 'failed', progress_fraction: null, detail: 'Stopped by user'}}]}, store.getState().pipelines, store.dispatch);
            assert(store.getState().calibration.error === null, 'Stopping a calibration showed an error');
            assert(!store.getState().calibration.isLoading, 'A stopped calibration still counts as loading');

            document.getElementById('result')!.textContent = 'passed';
        `},
        bundle: true, write: false, format: 'esm', alias: {'@': path.resolve('src')}, loader: {'.yaml': 'text'},
    });

    await page.addScriptTag({content: bundle.outputFiles[0].text, type: 'module'});
    await expect(page.locator('#result')).toHaveText('passed');
});
