import React, {useEffect, useMemo, useRef, useState} from 'react';
import {PipelineNetworkTimeline} from '@/components/pipeline-metrics/PipelineNetworkTimeline';
import {buildTimelineViewModel, TIMELINE_MIN_BAR_MS} from '@/components/pipeline-metrics/pipelineTimelineModel';
import {stageLabel} from '@/components/pipeline-metrics/pipelineTaskTopology';
import {metricsState, type MetricsState, requestedRunKey, runLabel, sortStages} from '@/components/pipeline-metrics/pipelineMetricsState';
import {stageDescription} from '@/components/pipeline-metrics/pipelineStageTooltips';
import {feedPipelineTimingStore, PipelineTimingStore} from '@/services/server/server-helpers/pipeline-timing-store';
import {PIPELINE_TIMELINE_FRAME_WINDOW, type RunTimingSnapshot} from '@/services/server/server-helpers/pipeline-timing-types';
import {ConnectionState} from '@/services/server/server-helpers/websocket-connection';
import {TransportService} from '@/services/server/transport/TransportService';
import {DEFAULT_HOST, DEFAULT_PORT, serverUrls} from '@/constants/server-urls';
import {loadFromStorage, STORAGE_KEYS} from '@/components/control-panels/server-connection/storage';
import IconButton from '@/components/ui-components/IconButton';
import {TabbedContent} from '@/components/ui-components/TabbedContent';
import SettingSelectInput from '@/components/common/settings-layout/setting-select-input';
import {modelsOfRun, runAwaitingModels, stageProvider, SystemInformationPanel} from '@/components/pipeline-metrics/SystemInformationPanel';
import {requestSystemInformation, type SystemInformation, type SystemInformationState, watchSystemInformation} from '@/services/server/system-information';
import '@/components/pipeline-metrics/pipeline-metrics.css';

const POLL_MS = 250;
// A run's models load after it starts; the window asks again this often, for about a minute per run.
const MODELS_RETRY_MS = 2000, MODELS_RETRIES = 30;

const STATE_TEXT: Record<Exclude<MetricsState, 'ready' | 'timing-disabled'>, string> = {
    'disconnected': 'Not connected to the FreeMoCap server. This window reconnects on its own.',
    'no-pipeline': 'No pipeline is reporting timing. Start real-time processing or process a recording in the main window.',
    'not-running': 'This pipeline is not running.',
};

const TURN_ON = 'To turn it on: in the main window, open Real-time processing settings, 2D tracking, and switch on "Log pipeline times".';

/** What the window says when the chosen run started with timing off, and exactly how to turn it on. */
export const TIMING_OFF_TEXT: Record<RunTimingSnapshot['mode'], string> = {
    realtime: `Pipeline timing is off for this real-time pipeline, so it sends no task events. ${TURN_ON} `
        + 'Then stop and start Real-time processing (click it twice): a running pipeline keeps the setting it started with.',
    posthoc: `Pipeline timing was off when this recording started processing, so it sends no task events. ${TURN_ON} `
        + 'The next recording you process is timed; a run keeps the setting it started with.',
};

export function StateNotice({state, run}: {state: Exclude<MetricsState, 'ready'>; run: RunTimingSnapshot | null}): React.ReactElement {
    return <p role="status" className={`pipeline-metrics-notice${state === 'timing-disabled' ? ' is-warning' : ''}`}>
        {state === 'timing-disabled' ? TIMING_OFF_TEXT[run?.mode ?? 'realtime'] : STATE_TEXT[state]}
    </p>;
}

/** The tooltip of the timing lines that read like frame loss. */
const TIMING_ONLY = 'This is about the timing display only. No camera frame is dropped. The dropped-frame count is in the server log.';

const ms = (value: number) => value.toFixed(value >= 100 ? 0 : 1);
// The main window saves its server address in storage this window shares.
function applySavedServer(): void {
    serverUrls.setHost(loadFromStorage(STORAGE_KEYS.SERVER_HOST, DEFAULT_HOST));
    serverUrls.setPort(loadFromStorage(STORAGE_KEYS.SERVER_PORT, DEFAULT_PORT));
}

export default function PipelineMetricsWindowPage(): React.ReactElement {
    const [store] = useState(() => new PipelineTimingStore());
    const [connected, setConnected] = useState(false);
    const [runs, setRuns] = useState<RunTimingSnapshot[]>([]);
    const [selectedKey, setSelectedKey] = useState<string | null>(() => requestedRunKey(window.location.hash));
    const [frozen, setFrozen] = useState<RunTimingSnapshot | null>(null);
    const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
    const [systemInformation, setSystemInformation] = useState<SystemInformationState>({info: null, loading: false, error: null});
    const refreshSystemInformation = useRef<() => void>(() => {});

    // The page's own title would otherwise name the window "FreeMoCap".
    useEffect(() => { document.title = 'FreeMoCap pipeline metrics'; }, []);

    // An opener that names a run (a posthoc card's "Open metrics") switches an open window to it.
    useEffect(() => {
        const onHash = () => {
            const key = requestedRunKey(window.location.hash);
            if (key) { setSelectedKey(key); setFrozen(null); }
        };
        window.addEventListener('hashchange', onHash);
        return () => window.removeEventListener('hashchange', onHash);
    }, []);

    // One more transport client, like the main window: it reconnects by itself and asks for timing on every connect.
    useEffect(() => {
        applySavedServer();
        // It draws no camera images, so it declines frames: the server then skips their JPEG, compose and encode work.
        const transport = new TransportService({url: serverUrls.getWebSocketUrl(), frames: false});
        const onState = (state: ConnectionState) => setConnected(state === ConnectionState.CONNECTED);
        transport.on('state-change', onState);
        const stopFeed = feedPipelineTimingStore(transport, store);
        // The static groups: fetched on every connect (a restarted or another server answers for itself) and on refresh.
        const systemWatch = watchSystemInformation(transport, signal => requestSystemInformation(serverUrls.getHttpUrl(), signal), setSystemInformation);
        refreshSystemInformation.current = systemWatch.refresh;
        const onStorage = (event: StorageEvent) => {
            if (event.key !== STORAGE_KEYS.SERVER_HOST && event.key !== STORAGE_KEYS.SERVER_PORT) return;
            applySavedServer();
            transport.updateUrl(serverUrls.getWebSocketUrl());
            transport.disconnect();
            transport.connect();
        };
        window.addEventListener('storage', onStorage);
        transport.connect();
        const poll = setInterval(() => setRuns(store.runs()), POLL_MS);
        return () => {
            clearInterval(poll);
            window.removeEventListener('storage', onStorage);
            stopFeed();
            systemWatch.stop();
            transport.off('state-change', onState);
            transport.disconnect();
        };
    }, [store]);

    const live = runs.find(run => run.key === selectedKey) ?? runs[0] ?? null;
    const run = frozen ?? live;
    const state = metricsState(connected, run);
    const awaitingModels = runAwaitingModels(systemInformation, run);
    const modelRetries = useRef(new Map<string, number>());
    useEffect(() => {
        const attempts = awaitingModels ? modelRetries.current.get(awaitingModels) ?? 0 : MODELS_RETRIES;
        if (!awaitingModels || attempts >= MODELS_RETRIES) return;
        const timer = setTimeout(() => {
            modelRetries.current.set(awaitingModels, attempts + 1);
            refreshSystemInformation.current();
        }, MODELS_RETRY_MS);
        return () => clearTimeout(timer);
    }, [awaitingModels, systemInformation]);
    const model = useMemo(() => buildTimelineViewModel({
        events: run?.events ?? [], configuredCameraFpsHz: run?.configuredCameraFpsHz ?? null, incompleteFrames: run?.incompleteFrames,
    }), [run]);

    return (
        <div className="pipeline-metrics-page">
            <div className="pipeline-metrics-header flex flex-row items-center gap-2 flex-wrap">
                <span className="title">Pipeline metrics</span>
                <span className={`text md ${connected ? 'text-success' : 'text-gray'}`}>
                    {connected ? 'Connected' : 'Not connected'}
                </span>
                <div className="flex-1"/>
                {runs.length > 0 && <SettingSelectInput label="Pipeline run" value={live?.key ?? ''} disabled={frozen != null}
                    options={runs.map(option => ({label: runLabel(option), value: option.key}))} onChange={setSelectedKey}/>}
                {/* Electron's window-open handler captures the window (pipeline-metrics-window.ts); a browser has no such handler. */}
                {navigator.userAgent.includes('Electron') && <IconButton icon="camera-icon" title="Save snapshot" ariaLabel="Save snapshot"
                    onClick={() => window.open('freemocap-snapshot:pipeline-metrics')}/>}
                <IconButton icon={frozen ? 'play-icon' : 'pause-icon'} title={frozen ? 'Resume' : 'Pause'}
                    onClick={() => setFrozen(frozen ? null : live)}/>
            </div>

            {/* The part above the tabs stays put; it shrinks and scrolls when the window is short, so the tabs keep their height. */}
            <div className="pipeline-metrics-top">
                {/* Host, GPUs, runtime, execution providers, models of the selected run and live load. */}
                <SystemInformationPanel state={systemInformation} run={run} connected={connected}
                    liveLoad={runs.find(entry => entry.liveLoad)?.liveLoad ?? null} onRefresh={() => refreshSystemInformation.current()}/>

                {state !== 'ready' || !run
                    ? <StateNotice state={state as Exclude<MetricsState, 'ready'>} run={run}/>
                    : <RunSummary run={run}/>}
            </div>

            {state === 'ready' && run && (
                <div className="pipeline-metrics-tabs">
                    <RunTabs run={run} info={systemInformation.info} model={model} selectedTaskId={selectedTaskId} onSelectTask={setSelectedTaskId}/>
                </div>
            )}
        </div>
    );
}

export function RunSummary({run}: {run: RunTimingSnapshot}): React.ReactElement {
    const lag = Object.entries(run.nodeLag);
    return (
        <div className="pipeline-metrics-summary flex flex-col gap-1">
            <p className="text md">
                {run.endToEnd
                    ? <>End-to-end per complete frame: <strong>{ms(run.endToEnd.meanMs)} ms</strong> mean
                        (range {ms(run.endToEnd.minMs)}–{ms(run.endToEnd.maxMs)} ms, {run.endToEnd.frames} frames)</>
                    : 'Waiting for a complete frame…'}
            </p>
            <p className="text sm pipeline-metrics-help">
                From each frame's own events: its first event start to its last event end. Frames are sampled about four times a second.
            </p>
            <p className="text sm text-gray">
                {run.mode === 'realtime'
                    ? `Dropped timing events: ${run.droppedInLastMessage} in the newest message, ${run.droppedSinceOpened} since this window opened.`
                    : 'Dropped timing events are not counted for a posthoc run: its buffer drops its oldest records silently while nothing reads them.'}
                {run.incompleteFrames.length > 0 && <span title={TIMING_ONLY} className="pipeline-metrics-warning-text"> · timing of {run.incompleteFrames.length} frame(s) still arriving</span>}
                {/* Lag and stall follow the camera rate; a posthoc run reads its videos as fast as it tracks. */}
                {run.mode === 'realtime' && lag.map(([kind, frames]) => <span key={kind} title={TIMING_ONLY} className={frames <= 3 ? 'pipeline-metrics-warning-text' : 'text-error'}> · {kind} timing reports {frames} frame(s) behind</span>)}
                {run.mode === 'realtime' && run.staleNodes.length > 0 && <span className="text-error"> · stalled: {run.staleNodes.join(', ')}</span>}
            </p>
        </div>
    );
}

/** The tabs under the summary: the timeline of the slower tasks first, then the full list of stages. */
export function RunTabs({run, info, model, selectedTaskId, onSelectTask}: {
    run: RunTimingSnapshot; info: SystemInformation | null; model: ReturnType<typeof buildTimelineViewModel>;
    selectedTaskId: string | null; onSelectTask: (taskId: string | null) => void;
}): React.ReactElement {
    return <TabbedContent tabs={[
        {label: 'Timeline', content: <div className="pipeline-metrics-tab-column">
            <p className="text sm pipeline-metrics-help pipeline-metrics-tab-intro">
                The timeline shows the newest {PIPELINE_TIMELINE_FRAME_WINDOW} frames and hides bars shorter than {TIMELINE_MIN_BAR_MS} ms.
                All stages lists every stage.
            </p>
            <div className="pipeline-metrics-timeline-frame">
                <PipelineNetworkTimeline model={model} selectedTaskId={selectedTaskId} onSelectTask={onSelectTask}/>
            </div>
        </div>},
        {label: 'All stages', content: <div className="pipeline-metrics-scroll"><StageTable run={run} info={info}/></div>},
    ]}/>;
}

/** The time of each stage of the run. */
export function StageTable({run, info}: {run: RunTimingSnapshot; info: SystemInformation | null}): React.ReactElement {
    const models = (info && modelsOfRun(info, run)?.models) ?? [];
    return (
        <div className="flex flex-col gap-1">
            {run.stages.length > 0 && <table className="pipeline-metrics-table pipeline-metrics-stage-table">
                <thead>
                    <tr>
                        <th>Stage</th><th>EP</th><th className="num">ms/frame</th><th className="num">FPS</th>
                        <th className="num">range (ms)</th><th className="num">frames</th>
                    </tr>
                </thead>
                <tbody>
                    {sortStages(run.stages).map(stage => (
                        <tr key={stage.sourceKey}>
                            <td title={stageDescription(stage)}>{stageLabel(stage.sourceKey, stage.stage, stage.cameraId)}</td>
                            <td>{stageProvider(stage.stage, models)}</td>
                            <td className="num">{ms(stage.meanMs)}</td>
                            <td className="num">{stage.fps.toFixed(1)}</td>
                            <td className="num">{ms(stage.minMs)}–{ms(stage.maxMs)}</td>
                            <td className="num">{stage.frames}</td>
                        </tr>
                    ))}
                </tbody>
            </table>}
            <p className="text sm pipeline-metrics-help">
                FPS is 1000 ÷ the stage's mean ms/frame: the rate that stage alone would allow, not the pipeline's frame rate.
                EP is the Execution Provider of a model's inference stage.
            </p>
        </div>
    );
}
