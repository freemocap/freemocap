// Run: node src/components/realtime-processing/run-realtime-processing-tests.mjs
import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {store} from '@/store';
import type {PipelineExecutionProvider, PipelineSetup} from '@/services/server/pipeline-setup';
import {declineOffer, pipelineNeeds, waitForPipelineDownloads, waitingPipelineStart} from '@/services/server/pipeline-start';
import {applyRealtimePipeline} from '@/store/slices/realtime';
import {DEFAULT_PIPELINE_SELECTION} from '@/types/pipeline-selection';
import {PipelineStartBody} from './pipeline-start-dialog';

const provider = (key: string, more: Partial<PipelineExecutionProvider> = {}): PipelineExecutionProvider => ({
    key, label: key.toUpperCase(), description: '', usable: true, experimental: false, installed: null, blocked: false,
    reason: null, download_bytes: 0, licences: [], devices: [], ...more,
});
const READY: PipelineSetup = {
    uses_execution_provider: true, execution_providers: [provider('cuda', {usable: false, installed: false}), provider('cpu')],
    auto: 'cpu', auto_install: null, auto_note: null, missing_description: false, missing_files: [], missing_bytes: 0,
    missing_hosts: [], download: null,
};
const NO_MODELS: PipelineSetup = {...READY, missing_bytes: 4.96e8, missing_hosts: ['huggingface.co'],
    missing_files: [{filename: 'a.onnx', model: 'a', bytes: 4.96e8, licence: 'Apache-2.0'}]};
const AUTO = DEFAULT_PIPELINE_SELECTION;

let requests: string[] = [];
const serve = (setup: PipelineSetup | null) => {
    globalThis.fetch = async input => {
        requests.push(new URL(input instanceof Request ? input.url : String(input)).pathname);
        return setup ? Response.json(setup) : new Response(null, {status: 500});
    };
};
const opened = async () => {
    for (let turn = 0; turn < 50 && !waitingPipelineStart(); turn++) await new Promise(resolve => setTimeout(resolve, 2));
    return waitingPipelineStart();
};
beforeEach(() => {
    requests = [];
    const saved = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {
        getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => {saved.set(key, value);},
    }});
});

test('missing models, and a chosen provider that cannot run, are required; a faster provider is an offer', () => {
    assert.equal(pipelineNeeds(NO_MODELS, AUTO).required, true);
    assert.equal(pipelineNeeds({...READY, missing_description: true}, AUTO).required, true);
    assert.equal(pipelineNeeds(READY, {...AUTO, execution_provider: 'cuda'}).required, true);
    const offered = pipelineNeeds({...READY, auto_install: 'cuda'}, AUTO);
    assert.deepEqual([offered.required, offered.offer?.key], [false, 'cuda']);
    assert.deepEqual(pipelineNeeds({...READY, uses_execution_provider: false, auto_install: 'cuda'}, AUTO), {required: false, offer: null});
});

test('a start of real-time processing with no models asks, and a cancel sends nothing and shows no error', async () => {
    serve(NO_MODELS);
    const config = store.getState().realtime.pipelineConfig;
    const start = store.dispatch(applyRealtimePipeline({...config, camera_node_config: {
        ...config.camera_node_config, skeleton_tracking_enabled: true, tracking_pipeline: AUTO}}));
    (await opened())!.answer(false);
    await start;
    assert.deepEqual(requests, ['/freemocap/onnx/pipelines/setup']);
    assert.equal(waitingPipelineStart(), null);
    assert.equal(store.getState().realtime.error, null);
    assert.equal(store.getState().realtime.isLoading, false);
});

test('the start goes on after the answer Start, and a declined offer does not come back', async () => {
    serve({...READY, auto_install: 'cuda'});
    const start = waitForPipelineDownloads(AUTO);
    (await opened())!.answer(true);
    await start;
    declineOffer('cuda');
    await waitForPipelineDownloads(AUTO);
    assert.equal(waitingPipelineStart(), null);
});

test('a ready computer, and a server that cannot answer, start with no question', async () => {
    serve(READY);
    await waitForPipelineDownloads(AUTO);
    serve(null);
    await waitForPipelineDownloads(AUTO);
    assert.equal(waitingPipelineStart(), null);
});

test('the dialog says what is needed and offers the download', () => {
    const body = (setup: PipelineSetup) => renderToStaticMarkup(
        <PipelineStartBody selection={AUTO} setup={setup} download={null} error={null} run={() => {}}/>);
    assert.match(body(NO_MODELS), /Standard pipeline needs its downloads.*496 MB.*>Download</s);
    assert.match(body({...READY, auto_install: 'cuda'}), /ready to start.*>Install</s);
    assert.match(body(READY), /Everything is ready/);
});
