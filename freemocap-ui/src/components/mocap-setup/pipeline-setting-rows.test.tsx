// Run: node src/components/realtime-processing/run-realtime-processing-tests.mjs
import assert from 'node:assert/strict';
import type {ReactElement, ReactNode} from 'react';
import {test} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {store} from '@/store';
import {mocapDetectorTypeChanged, mocapTrackingPipelineChanged} from '@/store/slices/mocap';
import type {PipelineDownload, PipelineExecutionProvider, PipelineSetup} from '@/services/server/pipeline-setup';
import {DEFAULT_PIPELINE_SELECTION, type PipelineSelection, type TrackingPipeline} from '@/types/pipeline-selection';
import {downloadText, PipelineRows} from './pipeline-setting-rows';

const provider = (key: string, label: string, more: Partial<PipelineExecutionProvider> = {}): PipelineExecutionProvider => ({
    key, label, description: `About ${label}.`, usable: true, experimental: false, installed: null, stopped: null, warning: null, can_check: false, reason: null,
    download_bytes: 0, licences: [], devices: [], ...more,
});
const CUDA = provider('cuda', 'NVIDIA CUDA', {installed: true, devices: [{key: 'gpu:0', name: 'RTX 3070'}]});
const CPU = provider('cpu', 'CPU');
const precisions = (...keys: string[]) => ['auto', ...keys].map(key => ({key, label: key === 'auto' ? 'Auto' : key.toUpperCase(), description: ''}));
const setupWith = (more: Partial<PipelineSetup> = {}): PipelineSetup => ({
    uses_execution_provider: true, precisions: precisions('fp32', 'fp16'), execution_providers: [CUDA, CPU], auto: 'cuda', auto_stopped: null, auto_instead: 'Tracking uses NVIDIA CUDA.', auto_install: null, auto_note: null,
    description_error: null, missing_files: [], missing_bytes: 0, missing_hosts: [], download: null, ...more,
});
const JOB: PipelineDownload = {
    kind: 'execution_provider', name: 'cuda', state: 'running', phase: 'download', bytes_done: 5e8, bytes_total: 1.009e9, error: null,
};
const offer = (key: string, name: string, more: Partial<TrackingPipeline> = {}): TrackingPipeline => ({
    key, name, description: `About ${name}.`, version: '1.0.0', is_default: false, experimental: false, made_by_user: false, problem: null,
    recording_problem: null, needs_download: false, needs_execution_provider: true, ...more,
});
const PIPELINES = [
    offer('first@test', 'First', {is_default: true}), offer('hands@test', 'Hands', {recording_problem: 'It finds no body.', needs_execution_provider: false}),
    offer('new@lab', 'New', {experimental: true, needs_download: true}), offer('mine@user', 'Mine', {made_by_user: true}),
    offer('broken@user', 'Broken', {made_by_user: true, problem: 'It names no node.'}),
];
const rows = (setup: PipelineSetup | null, more: {selection?: Partial<PipelineSelection>; context?: 'realtime' | 'posthoc'; download?: PipelineDownload} = {}) =>
    renderToStaticMarkup(<PipelineRows selection={{...DEFAULT_PIPELINE_SELECTION, ...more.selection}} onChange={() => {}}
        context={more.context ?? 'realtime'} controls={{setup, download: more.download ?? null, error: null, queued: null,
            run: async () => true, start: async () => {}, unqueue: () => {}, trackingPipelines: PIPELINES}}/>);

test('Auto names the provider that it selects, and a ready setup offers no download', () => {
    const html = rows(setupWith());
    assert.match(html, /Auto \(NVIDIA CUDA\)/);
    assert.doesNotMatch(html, />Install<|>Download</);
});

test('the Graphics card menu is always there, and Auto names the card that it uses', () => {
    const select = (html: string) => html.match(/<select aria-label="Graphics card".*?<\/select>/)![0];
    assert.match(select(rows(setupWith())), /value="auto" selected="">Auto \(RTX 3070\)<.*value="gpu:0">RTX 3070</);
    assert.match(select(rows(setupWith(), {selection: {execution_provider: 'cpu'}})), /selected="">Auto \(none, it uses the CPU\)</);
    assert.match(select(rows(setupWith(), {selection: {device: 'gpu:9'}})), /value="gpu:9" selected="">gpu:9 \(not available\)</);
    assert.match(select(rows(null)), /selected="">Auto</);
});

test('without GPU support, Auto says that it uses the CPU and offers the install with its size', () => {
    const html = rows(setupWith({auto: 'cpu', auto_install: 'cuda',
        execution_providers: [{...CUDA, usable: false, installed: false, download_bytes: 1.009e9, devices: []}, CPU]}));
    assert.match(html, /Tracking uses CPU/);
    assert.match(html, /install NVIDIA CUDA \(1\.0 GB\)/);
    assert.match(html, />Install</);
});

test('missing model files show their number, size, source and licence before a download', () => {
    const html = rows(setupWith({missing_bytes: 3e8, missing_hosts: ['huggingface.co'], missing_files: [
        {filename: 'a.onnx', model: 'a', bytes: 1e8, licence: 'Apache-2.0'}, {filename: 'b.onnx', model: 'b', bytes: 2e8, licence: 'Apache-2.0'}]}));
    assert.match(html, /2 model files\s*\(300 MB\) from huggingface\.co/);
    assert.match(html, /Licence: Apache-2\.0\./);
    assert.match(html, />Download</);
});

test('a pipeline that is gone stays selected and says why, and offers no download', () => {
    const html = rows(setupWith({description_error: 'The pipeline gone@user is not on this computer.', missing_bytes: null}), {selection: {pipeline: 'gone@user'}});
    assert.match(html, /gone@user is not on this computer\. FreeMoCap tries again/);
    assert.doesNotMatch(html, />Download<|>Get description</);
});

test('the menu has the names of the pipeline files, and marks a pipeline that needs a download or is experimental', () => {
    const html = rows(setupWith());
    const option = (name: string) => html.match(new RegExp(`role="option"[^>]*>(?:(?!</button>).)*${name}.*?</button>`))![0];
    assert.match(option('New'), /download-icon.*warning-icon/);
    assert.doesNotMatch(option('First'), /-icon/);
    assert.match(option('Mine'), /aria-label="Your pipeline"/);
    assert.match(option('Broken'), /aria-disabled="true".*It names no node\./);
    assert.match(html, /<\/button><\/div><p[^>]*>.*Needs a download.*Your pipeline.*Experimental/);
    assert.match(html, /aria-label="Pipeline: First"/, 'With no choice, the menu shows the default of the server');
});

test('a running download replaces the install button with its progress and a cancel button', () => {
    const html = rows(setupWith({auto: 'cpu', auto_install: 'cuda'}), {download: JOB});
    assert.match(html, /Downloading NVIDIA CUDA: 500 MB of 1\.0 GB/);
    assert.match(html, />Cancel</);
    assert.doesNotMatch(html, />Install</);
    assert.match(downloadText({...JOB, state: 'failed', error: 'offline'}, setupWith(), []), /NVIDIA CUDA failed: offline/);
});

test('a provider that Windows downloads shows no size of 0 MB and no empty list of licences', () => {
    const amd = provider('amdgpu', 'AMD GPU (Windows ML)', {usable: false, experimental: true, installed: false});
    const setup = setupWith({auto: 'cpu', execution_providers: [amd, CPU]});
    const html = rows(setup, {selection: {execution_provider: 'amdgpu'}});
    assert.match(html, /AMD GPU \(Windows ML\) is a download by Windows, which gives no size\..*>Install</);
    assert.doesNotMatch(html, /0 MB|Licences/);
    assert.equal(downloadText({...JOB, name: 'amdgpu', bytes_done: 0, bytes_total: null}, setup, []), 'Downloading AMD GPU (Windows ML)…');
});

const STOPPED = {...CUDA, usable: false, stopped: 'NVIDIA CUDA gave wrong results in a test on this computer, so it is stopped.', can_check: true};

test('a provider that failed a test stays selected, and can be tested again or used anyway', () => {
    const html = rows(setupWith({execution_providers: [STOPPED, CPU]}), {selection: {execution_provider: 'cuda'}});
    assert.match(html, /<option value="cuda" selected="">NVIDIA CUDA \(stopped after a failure\)/);
    assert.match(html, /gave wrong results in a test.*>Use it anyway<.*>Check again</);
    // Two crashes of the app: a passed test keeps this stop.
    assert.doesNotMatch(rows(setupWith({execution_providers: [{...STOPPED, can_check: false}, CPU]}), {selection: {execution_provider: 'cuda'}}), />Check again</);
});

test('Auto says which provider is stopped and what it uses in its place, and hides the buttons during a new test', () => {
    const setup = setupWith({auto: 'cpu', auto_stopped: 'cuda', auto_instead: 'Tracking uses the CPU, which is slower but accurate.', execution_providers: [STOPPED, CPU]});
    assert.match(rows(setup), /so it is stopped\. Tracking uses the CPU, which is slower but accurate\..*>Use it anyway<.*>Check again</);
    const check: PipelineDownload = {...JOB, kind: 'execution_provider_check', phase: 'verify'};
    assert.match(rows(setup, {download: check}), /Testing NVIDIA CUDA on this computer….*>Cancel</);
    assert.doesNotMatch(rows(setup, {download: check}), />Use it anyway<|>Check again</);
    assert.match(rows(setup, {download: {...check, state: 'failed', error: 'difference 3'}}), /failed the test again: difference 3.*>Check again</);
});

test('a provider that the user allowed after a failed test keeps its warning, also on Auto', () => {
    const allowed = {...CUDA, warning: 'Tracking results may be wrong.', can_check: true};
    for (const execution_provider of [null, 'cuda'])
        assert.match(rows(setupWith({execution_providers: [allowed, CPU]}), {selection: {execution_provider}}),
            /Tracking results may be wrong\..*>Stop using it<.*>Check again</);
});

test('a provider that is not installed is saved when it is picked, so a start cannot use another one unseen', () => {
    const saved: PipelineSelection[] = [];
    const tree = PipelineRows({selection: DEFAULT_PIPELINE_SELECTION, onChange: selection => saved.push(selection), context: 'posthoc',
        controls: {setup: setupWith({auto: 'cpu', execution_providers: [{...CUDA, usable: false, installed: false}, CPU]}), download: null,
            error: null, queued: null, run: async () => true, start: async () => {}, unqueue: () => {}, trackingPipelines: []}});
    const find = (node: ReactNode): ReactElement<any> | undefined => {
        if (Array.isArray(node)) return node.map(find).find(Boolean);
        const element = node as ReactElement<any> | null;
        if (!element?.props) return undefined;
        return element.props.label === 'Execution Provider' ? element.props.control : find(element.props.children);
    };
    find(tree)!.props.onChange('cuda');
    assert.deepEqual(saved, [{...DEFAULT_PIPELINE_SELECTION, execution_provider: 'cuda'}]);
});

test('Precision is Auto by default, offers what the server lists, and keeps a saved choice that the pipeline does not have', () => {
    const select = (html: string) => html.match(/<select aria-label="Precision".*?<\/select>/)![0];
    assert.match(select(rows(setupWith())), /value="auto" selected="">Auto<.*>FP32<.*>FP16</);
    assert.match(select(rows(setupWith({precisions: precisions('fp32', 'int8')}))), />INT8</);
    assert.match(select(rows(setupWith(), {selection: {precision: 'int8'}})), /value="int8" selected="">INT8 \(not in this pipeline\)</);
    // A save from before this setting.
    assert.match(select(rows(setupWith(), {selection: {precision: undefined}})), /value="auto" selected=""/);
});

test('a CPU pipeline has no provider rows, and a recording cannot use a pipeline that finds no body', () => {
    assert.doesNotMatch(rows(null, {selection: {pipeline: 'hands@test'}}), /Execution Provider|Precision|Confidence/);
    assert.doesNotMatch(rows(null), /It finds no body/);
    assert.match(rows(null, {context: 'posthoc'}), /aria-disabled="true"[^>]*><span[^>]*>Hands<small>It finds no body/);
});

test('a pipeline replaces a selected DLC model, and the legacy tracker keeps it', () => {
    store.dispatch(mocapDetectorTypeChanged('dlc'));
    store.dispatch(mocapTrackingPipelineChanged(null));
    assert.equal(store.getState().mocap.config.detectorType, 'dlc');
    store.dispatch(mocapTrackingPipelineChanged(DEFAULT_PIPELINE_SELECTION));
    assert.equal(store.getState().mocap.config.detectorType, 'rtmpose');
});
