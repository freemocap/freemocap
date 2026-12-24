// Run: node src/components/realtime-processing/run-realtime-processing-tests.mjs
import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {Provider} from 'react-redux';
import {usePipelineSetup} from '@/hooks/usePipelineSetup';
import {store} from '@/store';
import type {PipelineDownload, PipelineExecutionProvider, PipelineSetup} from '@/services/server/pipeline-setup';
import {declineOffer, forgetDeclinedOffer, pipelineNeeds, waitForPipelineDownloads, waitingPipelineStart} from '@/services/server/pipeline-start';
import {applyRealtimePipeline} from '@/store/slices/realtime';
import {DEFAULT_PIPELINE_SELECTION} from '@/types/pipeline-selection';
import type {DownloadControls} from './pipeline-setting-rows';
import {DownloadBothButton, PipelineStartBody} from './pipeline-start-dialog';

const provider = (key: string, more: Partial<PipelineExecutionProvider> = {}): PipelineExecutionProvider => ({
    key, label: key.toUpperCase(), description: '', usable: true, experimental: false, installed: null, stopped: null, warning: null, can_check: false,
    reason: null, download_bytes: 0, licences: [], devices: [], ...more,
});
const READY: PipelineSetup = {
    uses_execution_provider: true, precisions: ['fp32', 'fp16'], execution_providers: [provider('cuda', {usable: false, installed: false}), provider('cpu')],
    auto: 'cpu', auto_stopped: null, auto_instead: 'Tracking uses the CPU, which is slower but accurate.', auto_install: null, auto_note: null, description_error: null, missing_files: [], missing_bytes: 0,
    missing_hosts: [], download: null,
};
const NO_MODELS: PipelineSetup = {...READY, missing_bytes: 4.96e8, missing_hosts: ['huggingface.co'],
    missing_files: [{filename: 'a.onnx', model: 'a', bytes: 4.96e8, licence: 'Apache-2.0'}]};
const AUTO = DEFAULT_PIPELINE_SELECTION;

const controls = (setup: PipelineSetup, more: Partial<DownloadControls> = {}): DownloadControls => ({
    setup, download: null, error: null, queued: null, run: async () => true, start: async () => {}, unqueue: () => {}, trackingPipelines: {}, ...more,
});
const body = (setup: PipelineSetup, more?: Partial<DownloadControls>) => renderToStaticMarkup(
    <PipelineStartBody selection={AUTO} controls={controls(setup, more)}/>);
const both = (setup: PipelineSetup, more?: Partial<DownloadControls>) => renderToStaticMarkup(
    <DownloadBothButton selection={AUTO} controls={controls(setup, more)}/>);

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
        removeItem: (key: string) => {saved.delete(key);},
    }});
});

test('missing models, and a chosen provider that cannot run, are required; a faster provider is an offer', () => {
    assert.equal(pipelineNeeds(NO_MODELS, AUTO).required, true);
    assert.equal(pipelineNeeds({...READY, description_error: 'offline'}, AUTO).required, true);
    assert.equal(pipelineNeeds(READY, {...AUTO, execution_provider: 'cuda'}).required, true);
    const offered = pipelineNeeds({...READY, auto_install: 'cuda'}, AUTO);
    assert.deepEqual([offered.required, offered.offer?.key], [false, 'cuda']);
    assert.deepEqual(pipelineNeeds({...READY, uses_execution_provider: false, auto_install: 'cuda'}, AUTO), {required: false, offer: null, installing: false});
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

test('the dialog opens with the answer that the start got, so it does not wait for a second one', async () => {
    serve(NO_MODELS);
    const start = waitForPipelineDownloads(AUTO);
    const waiting = (await opened())!;
    // A static render runs no effects, so the request of the hook never gets an answer here.
    const Opened = () => <PipelineStartBody selection={AUTO} controls={usePipelineSetup(AUTO.pipeline, waiting.setup)}/>;
    const html = renderToStaticMarkup(<Provider store={store}><Opened/></Provider>);
    waiting.answer(true);
    await start;
    assert.doesNotMatch(html, /Reading what this computer has/);
    assert.match(html, /needs its downloads.*>Download</s);
});

test('the start goes on after the answer Start, and a declined offer does not come back', async () => {
    serve({...READY, auto_install: 'cuda'});
    const start = waitForPipelineDownloads(AUTO);
    (await opened())!.answer(true);
    await start;
    declineOffer('cuda', null);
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
    assert.match(body(NO_MODELS), /Standard pipeline needs its downloads.*496 MB.*>Download</s);
    assert.match(body({...READY, auto_install: 'cuda'}), /ready to start.*>Install</s);
    assert.match(body(READY), /Everything is ready/);
});

test('after an install whose test failed, the dialog shows why and still lets tracking start', () => {
    const setup = {...READY, auto_stopped: 'cuda', execution_providers: [
        provider('cuda', {usable: false, installed: true, stopped: 'CUDA crashed in a test on this computer, so it is stopped.', can_check: true}), provider('cpu')]};
    assert.match(body(setup), /Everything is ready.*CUDA crashed in a test.*>Use it anyway<.*>Check again</s);
    assert.equal(pipelineNeeds(setup, AUTO).required, false);
});

test('both sections stay on the screen while one of them works, waits or is done', () => {
    const missing = {...NO_MODELS, auto_install: 'cuda'};
    const job = (kind: PipelineDownload['kind'], name: string): PipelineDownload =>
        ({kind, name, state: 'running', phase: 'download', bytes_done: 1e8, bytes_total: 4.96e8, error: null});
    const models = job('model_files', 'standard');
    assert.match(body(missing, {download: models}), /Downloading the Standard model files: 100 MB.*>Cancel<.*>Install</s);
    assert.match(body(missing, {download: models, queued: 'execution_provider'}), /Downloading the Standard.*Waiting for the other download/s);
    assert.match(body(missing, {download: job('execution_provider', 'cuda')}), />Download<.*Downloading CUDA: 100 MB.*>Cancel</s);
    assert.match(body({...READY, auto_install: 'cuda'}, {download: job('execution_provider', 'cuda')}),
        /model files are on this computer.*Downloading CUDA/s);
    assert.match(body(READY), /model files are on this computer.*Tracking uses CPU/s);
});

test('one button gets both, only while both are missing and nothing runs', async () => {
    const missing = {...NO_MODELS, auto_install: 'cuda', execution_providers: [
        provider('cuda', {usable: false, installed: false, download_bytes: 1.04e8}), provider('cpu')]};
    assert.match(both(missing), />Download and install both \(600 MB\)</);
    assert.equal(both(missing, {queued: 'execution_provider'}), '');
    assert.equal(both(NO_MODELS), '');
    assert.equal(both({...missing, missing_files: []}), '');
});

test('the question comes back after a stopped install, after a new install, and while an install still runs', async () => {
    const asks = async (setup: PipelineSetup) => {
        serve(setup);
        const start = waitForPipelineDownloads(AUTO);
        const asked = await Promise.race([opened(), start.then(() => null)]);
        asked?.answer(true);
        await start;
        return asked !== null;
    };
    const offered = {...READY, auto_install: 'cuda'};
    const install: PipelineDownload = {kind: 'execution_provider', name: 'cuda', state: 'cancelled', phase: 'download',
        bytes_done: 0, bytes_total: null, error: null};
    declineOffer('cuda', install);
    assert.equal(await asks(offered), true);
    declineOffer('cuda', null);
    assert.equal(await asks(offered), false);
    assert.equal(await asks({...READY, download: {...install, state: 'running', phase: 'verify'}}), true);
    forgetDeclinedOffer();
    assert.equal(await asks(offered), true);
});
