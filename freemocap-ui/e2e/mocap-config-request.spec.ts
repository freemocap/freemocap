import {test, expect} from '@playwright/test';
import {build} from 'esbuild';
import path from 'node:path';

test.use({channel: process.env.PLAYWRIGHT_CHANNEL});

test('Mocap requests keep person alignment and custom transforms independent of board alignment', async ({page}) => {
    page.on('pageerror', error => {throw error;});
    const requests: {mocapTaskConfig: {
        exportToBlender: boolean; autoOpenBlendFile: boolean;
        bodyAlignment: {mode: 'auto' | 'calibration' | 'person'; additional_transform: {matrix: number[]} | null};
        filterConfig: {enabled: boolean; method: string; cutoff: number; order: number};
    }}[] = [];
    await page.route('http://localhost:53117/**', async route => {
        if (route.request().method() === 'GET') {
            await route.fulfill({json: {server_instance_id: '11111111-1111-4111-8111-111111111111', revision: 0, recording_owners: [], tasks: []}});
            return;
        }
        const body = route.request().postDataJSON();
        requests.push({mocapTaskConfig: body.mocapTaskConfig ?? body.config});
        await route.fulfill({json: {success: true, task_id: 'task', recording_id: 'sample', recording_parent_directory: 'C:/recordings'}, headers: {'Access-Control-Allow-Origin': '*'}});
    });
    await page.route('**/onnx/pipelines/setup*', route => route.fulfill({json: {description_error:null,missing_files:[],uses_execution_provider:true,execution_providers:[],auto_install:null,download:null,precisions:[]}}));
    await page.route('http://localhost:53117/', route => route.fulfill({contentType: 'text/html', body: '<output id="result"></output>'}));
    await page.goto('http://localhost:53117/');
    const bundle = await build({
        stdin: {contents: `
            import {store} from './src/store/store';
            import {bodyAlignmentModeUpdated, referenceTransformUpdated, referenceTransformEnabledUpdated, posthocFilterConfigUpdated} from './src/store/slices/mocap/mocap-slice';
            import {calibrationConfigUpdated} from './src/store/slices/calibration';
            import {CalibrationAlignmentMethodSchema} from './src/store/slices/calibration/calibration-types';
            import {activeRecordingSet} from './src/store/slices/active-recording/active-recording-slice';
            import {startMocapRecording, stopMocapRecording, processMocapRecording} from './src/store/slices/mocap/mocap-thunks';
            async function run(): Promise<void> {
                const defaults = store.getState();
                if (!defaults.blender.exportToBlenderEnabled || !defaults.blender.autoOpenBlendFile) throw new Error('Blender export and opening must default on');
                if (!defaults.mocap.config.exportAfterProcessing || JSON.stringify(defaults.mocap.config.exportFormats) !== JSON.stringify(['npz', 'wide_csv', 'notebook'])) throw new Error('Standard scientific exports must default on');
                store.dispatch(activeRecordingSet({baseDirectory: 'C:/recordings', recordingName: 'sample', origin: 'browsed'}));
                if (store.getState().mocap.config.bodyAlignmentMode !== 'auto') throw new Error('Alignment must default to auto');
                store.dispatch(referenceTransformUpdated([0,-1,0,125,1,0,0,-80,0,0,1,42,0,0,0,1]));
                for (const alignmentMethod of [CalibrationAlignmentMethodSchema.enum.charuco, null]) {
                    for (const alignmentMode of ['auto', 'calibration', 'person']) {
                        for (const transformEnabled of [true, false]) {
                            store.dispatch(calibrationConfigUpdated({alignmentMethod}));
                            store.dispatch(bodyAlignmentModeUpdated(alignmentMode));
                            store.dispatch(referenceTransformEnabledUpdated(transformEnabled));
                            store.dispatch(posthocFilterConfigUpdated({enabled: true, cutoff: 4.5, order: 3}));
                            await store.dispatch(startMocapRecording()).unwrap();
                            await store.dispatch(stopMocapRecording()).unwrap();
                            await store.dispatch(processMocapRecording()).unwrap();
                        }
                    }
                }
                document.getElementById('result')!.textContent = 'done';
            }
            void run().catch((error: unknown) => {document.getElementById('result')!.textContent = String(error); throw error;});
        `, resolveDir: path.resolve('.'), loader: 'ts'},
        bundle: true, write: false, outdir: 'mocap-request-test-bundle', format: 'esm',
        loader: {'.yaml': 'text'},
        alias: {'@': path.resolve('src')},
    });
    for (const file of bundle.outputFiles) {
        if (file.path.endsWith('.css')) await page.addStyleTag({content: file.text});
        else await page.addScriptTag({content: file.text, type: 'module'});
    }
    await expect(page.locator('#result')).toHaveText('done');
    expect(requests).toHaveLength(36);
    for (const [index, request] of requests.entries()) {
        if (index % 3 === 2) {
            expect(request.mocapTaskConfig.exportToBlender).toBe(true);
            expect(request.mocapTaskConfig.autoOpenBlendFile).toBe(true);
        }
        const combination = Math.floor(index / 3) % 6;
        expect(request.mocapTaskConfig.filterConfig).toEqual({enabled: true, method: 'butter_low_pass', cutoff: 4.5, order: 3});
        expect(request.mocapTaskConfig.bodyAlignment).toEqual({
            mode: ['auto', 'calibration', 'person'][Math.floor(combination / 2)],
            additional_transform: combination % 2 === 0
                ? {matrix: [0,-1,0,125,1,0,0,-80,0,0,1,42,0,0,0,1]}
                : null,
        });
    }
});

