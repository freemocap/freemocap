import assert from 'node:assert/strict';
import {test} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import type {SystemInformation} from '@/services/server/system-information';
import {MISSING} from './SystemInformationPanel';
import {RunSummary, RunTabs, StageTable, StateNotice} from './PipelineMetricsWindowPage';
import {buildTimelineViewModel, TIMELINE_MIN_BAR_MS} from './pipelineTimelineModel';
import {requestedRunKey, runLabel} from './pipelineMetricsState';
import type {RunTimingSnapshot} from '@/services/server/server-helpers/pipeline-timing-types';

function run(overrides: Partial<RunTimingSnapshot> = {}): RunTimingSnapshot {
    return {key: 'realtime:p1', mode: 'realtime', pipelineId: 'p1', cameraGroupId: 'group1', recordingName: null,
        active: true, timingEnabled: true, configuredCameraFpsHz: 30, events: [], incompleteFrames: [],
        nodeLag: {aggregator: 2}, staleNodes: ['skeleton_inference'], droppedInLastMessage: 0, droppedSinceOpened: 0,
        endToEnd: null, stages: [], liveLoad: null, receivedAtMs: 0, ...overrides};
}

test('a posthoc run is labelled by its recording, else its pipeline id', () => {
    assert.equal(runLabel(run()), 'Real-time · camera group group1');
    assert.equal(runLabel(run({mode: 'posthoc', cameraGroupId: null, recordingName: 'session_1'})), 'Posthoc · session_1');
    assert.equal(runLabel(run({mode: 'posthoc', cameraGroupId: null})), 'Posthoc · p1');
});

test('lag and stall show for a realtime run and are hidden for a posthoc run', () => {
    const realtime = renderToStaticMarkup(<RunSummary run={run()}/>);
    assert.match(realtime, /aggregator timing reports 2 frame\(s\) behind/);
    assert.match(realtime, /stalled: skeleton_inference/);
    const posthoc = renderToStaticMarkup(<RunSummary run={run({mode: 'posthoc', key: 'posthoc:p1', cameraGroupId: null})}/>);
    assert.doesNotMatch(posthoc, /aggregator timing|stalled/);
});

test('the window reads the run to preselect from its hash', () => {
    assert.equal(requestedRunKey('#/pipeline-metrics?pipeline=posthoc%3Aabc-1'), 'posthoc:abc-1');
    assert.equal(requestedRunKey('#/pipeline-metrics'), null);
});

test('timing off says how to turn it on, and that real-time processing must restart', () => {
    const realtime = renderToStaticMarkup(<StateNotice state="timing-disabled" run={run({timingEnabled: false})}/>);
    assert.match(realtime, /off for this real-time pipeline/);
    assert.match(realtime, /open Real-time processing settings, 2D tracking/);
    assert.match(realtime, /&quot;Log pipeline times&quot;/);
    assert.match(realtime, /stop and start Real-time processing/);
    const posthoc = renderToStaticMarkup(<StateNotice state="timing-disabled" run={run({mode: 'posthoc', timingEnabled: false})}/>);
    assert.match(posthoc, /off when this recording started processing/);
    assert.match(posthoc, /next recording you process is timed/);
});

test('a posthoc run says its dropped timing events are not counted', () => {
    const posthoc = renderToStaticMarkup(<RunSummary run={run({mode: 'posthoc', key: 'posthoc:p1', cameraGroupId: null, droppedSinceOpened: 0})}/>);
    assert.match(posthoc, /not counted for a posthoc run/);
    assert.doesNotMatch(posthoc, /since this window opened/);
    assert.match(renderToStaticMarkup(<RunSummary run={run()}/>), /since this window opened/);
});

test('the timing lines say they are about the timing display, with a tooltip', () => {
    const tooltip = 'This is about the timing display only. No camera frame is dropped. The dropped-frame count is in the server log.';
    const html = renderToStaticMarkup(<RunSummary run={run({incompleteFrames: [7, 8],
        nodeLag: {aggregator: 2, skeleton_inference: 5}})}/>);
    assert.match(html, new RegExp(`<span title="${tooltip}" class="pipeline-metrics-warning-text"> · timing of 2 frame\\(s\\) still arriving</span>`));
    assert.match(html, new RegExp(`<span title="${tooltip}" class="pipeline-metrics-warning-text"> · aggregator timing reports 2 frame\\(s\\) behind</span>`));
    assert.match(html, new RegExp(`<span title="${tooltip}" class="text-error"> · skeleton_inference timing reports 5 frame\\(s\\) behind</span>`));
    assert.doesNotMatch(html, /incomplete frame|\+2/);
});

test('the EP column shows the execution provider that the server gives for an inference stage, else a dash', () => {
    const stage = (name: string) => ({sourceKey: `skeleton_inference:${name}`, stage: name, nodeKind: 'skeleton_inference', cameraId: null,
        meanMs: 2, minMs: 1, maxMs: 3, fps: 500, frames: 9});
    const timed = run({stages: ['frame_read', 'person.preprocess', 'person.inference', 'body.inference'].map(stage)});
    const info = {runs: [{mode: 'realtime', pipeline_id: 'p1',
        models: [{node: 'person', key: 'yolox', execution_provider: 'ep-name-from-the-server'}]}]} as unknown as SystemInformation;
    const engines = (shownInfo: SystemInformation | null) => Object.fromEntries(
        [...renderToStaticMarkup(<StageTable run={timed} info={shownInfo}/>).matchAll(/<tr><td[^>]*>([^<]+)<\/td><td>([^<]*)<\/td>/g)].map(([, label, engine]) => [label, engine]));
    assert.deepEqual(engines(info), {'Frame read': MISSING, 'person.preprocess': MISSING, 'person.inference': 'ep-name-from-the-server', 'body.inference': MISSING});
    assert.deepEqual(new Set(Object.values(engines(null))), new Set([MISSING]));
});

test('the summary ends at the dropped timing events; the stage table is only in the All stages tab', () => {
    const ready = run({stages: [{sourceKey: 'node:aggregator', stage: 'aggregator', nodeKind: 'aggregator', cameraId: null, meanMs: 2, minMs: 1,
        maxMs: 3, fps: 500, frames: 9}]});
    const summary = renderToStaticMarkup(<RunSummary run={ready}/>);
    assert.doesNotMatch(summary, /<table|FPS is 1000/);
    const model = buildTimelineViewModel({events: [], configuredCameraFpsHz: 30});
    const tabs = renderToStaticMarkup(<RunTabs run={ready} info={null} model={model} selectedTaskId={null} onSelectTask={() => {}}/>);
    const [timeline, stages] = tabs.split('pipeline-metrics-scroll');
    assert.match(timeline, new RegExp(`hides bars shorter than ${TIMELINE_MIN_BAR_MS} ms`));
    assert.doesNotMatch(timeline, /<table/);
    assert.match(stages, /<table.*FPS is 1000/);
});
