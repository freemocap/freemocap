// The rows that choose a SkellyTracker pipeline, for the realtime and the posthoc tracking settings.
import type {ReactNode} from 'react';
import SettingRow from '@/components/common/settings-layout/setting-row';
import SettingSelectInput from '@/components/common/settings-layout/setting-select-input';
import SettingToggleSwitch from '@/components/common/settings-layout/setting-toggle-switch';
import ButtonSm from '@/components/ui-components/ButtonSm';
import ValueSelector from '@/components/ui-components/ValueSelector';
import {usePipelineSetup, type QueuedDownload} from '@/hooks/usePipelineSetup';
import {
    allowExecutionProvider, cancelPipelineDownload, checkExecutionProvider, downloadModelFiles, installExecutionProvider, isDownloading, megabytes,
    stopExecutionProvider,
    type PipelineDownload, type PipelineExecutionProvider, type PipelineSetup,
} from '@/services/server/pipeline-setup';
import {forgetDeclinedOffer} from '@/services/server/pipeline-start';
import {DEFAULT_PIPELINE_SELECTION, findPipeline, pipelineLabel, pipelineOptions, type PipelineSelection, type TrackingPipelines} from '@/types/pipeline-selection';
import {CONFIDENCE_INFO} from './detector-setting-rows';
import PipelineSelect from './pipeline-select';

const LEGACY_INFO = {
    title: 'Use legacy tracker',
    text: <>
        <p>Track with the earlier version of SkellyTracker and its own settings.</p>
        <p><em>DLC models run only on the legacy tracker.</em></p>
    </>,
};

const pipelineInfo = (pipelines: TrackingPipelines) => ({
    title: 'Pipeline',
    text: pipelines.length ? pipelines.map(({key, name, description}) =>
        <p key={key}><strong>{name}</strong>{description && ` — ${description}`}</p>) : 'What finds the points of the person in each image.',
});

const PROVIDER_INFO = {
    title: 'Execution Provider',
    text: <>
        <p>The software that runs the tracking models on your graphics card or CPU.</p>
        <p><strong>Auto</strong> selects the fastest one that is installed.</p>
    </>,
};

const DEVICE_INFO = {
    title: 'Graphics card',
    text: 'The graphics card that runs the tracking models. Auto selects the one with the most memory.',
};

const precisionInfo = (precisions: PipelineSetup['precisions']) => ({
    title: 'Precision',
    text: <>
        <p>The number format of the tracking models.</p>
        {precisions.map(({key, label, description}) => <p key={key}><strong>{label}</strong>{description && ` — ${description}`}</p>)}
    </>,
});

const AUTO = 'auto';

function providerOptionLabel(provider: PipelineExecutionProvider): string {
    const note = provider.installed === false ? 'not installed' : provider.stopped ? 'stopped after a failure' : provider.warning ? 'failed a test'
        : provider.experimental ? 'experimental' : !provider.usable ? 'not available' : '';
    return note ? `${provider.label} (${note})` : provider.label;
}

/** What the download is doing, for the user. */
export function downloadText(download: PipelineDownload, setup: PipelineSetup | null, pipelines: TrackingPipelines): string {
    const name = download.kind === 'model_files' ? `the ${pipelineLabel(download.name || null, pipelines)} model files`
        : setup?.execution_providers.find(row => row.key === download.name)?.label ?? download.name;
    if (download.kind === 'execution_provider_check') return download.state === 'failed' ? `${name} failed the test again: ${download.error}`
        : download.state === 'cancelling' ? `Stopping the test of ${name}…` : `Testing ${name} on this computer…`;
    if (download.state === 'failed') return `The download of ${name} failed: ${download.error}`;
    if (download.state === 'cancelling') return `Stopping the download of ${name}…`;
    if (download.phase !== null && download.phase !== 'download') return `Installing ${name}…`;
    // Windows ML gives no bytes for its own download.
    if (!download.bytes_done && !download.bytes_total) return `Downloading ${name}…`;
    const total = download.bytes_total ? ` of ${megabytes(download.bytes_total)}` : '';
    return `Downloading ${name}: ${megabytes(download.bytes_done)}${total}`;
}

/** The state of the downloads, and the commands that change it. */
export type DownloadControls = Pick<ReturnType<typeof usePipelineSetup>, 'setup' | 'download' | 'error' | 'run' | 'start' | 'queued' | 'unqueue' | 'trackingPipelines'>;

export const modelFilesDownload = (pipeline: string | null): QueuedDownload =>
    ({kind: 'model_files', command: () => downloadModelFiles(pipeline)});
export const providerDownload = (key: string): QueuedDownload =>
    ({kind: 'execution_provider', command: () => {
        forgetDeclinedOffer();
        return installExecutionProvider(key);
    }});

/** The provider that the user can install for this choice. `null` is Auto. */
export function installableProvider(setup: PipelineSetup | null, chosen: string | null): PipelineExecutionProvider | undefined {
    const key = chosen ?? setup?.auto_install;
    return setup?.execution_providers.find(provider => provider.key === key && provider.installed === false);
}

function Offer({children, button, onClick, more}: {children: ReactNode; button?: string; onClick?: () => void; more?: ReactNode}) {
    return <div className="settings-note settings-note-dismissable settings-note-offer" role="status">
        <span>{children}</span>
        {button && <ButtonSm text={button} className="setting-action-button" onClick={onClick}/>}
        {more}
    </div>;
}

/** The running or waiting download of one kind, or how it failed. */
function DownloadNote({controls: {setup, download, run, unqueue, trackingPipelines}, running, waiting}: {
    controls: DownloadControls; running: boolean; waiting: boolean;
}) {
    if (running) return <Offer button="Cancel" onClick={() => void run(cancelPipelineDownload)}>{downloadText(download!, setup, trackingPipelines)}</Offer>;
    if (waiting) return <Offer button="Cancel" onClick={unqueue}>Waiting for the other download to end…</Offer>;
    return null;
}

/** The model files that a pipeline still needs. `showReady` keeps a line when nothing is missing. */
export function ModelFilesNote({pipeline, controls, showReady = false}: {
    pipeline: string | null; controls: DownloadControls; showReady?: boolean;
}) {
    const {setup, download, error, start, queued, trackingPipelines} = controls;
    // A pipeline with no provider section shows each download here.
    const mine = download?.kind === 'model_files' || setup?.uses_execution_provider === false;
    const running = mine && isDownloading(download);
    const waiting = queued === 'model_files';
    const get = () => void start(modelFilesDownload(pipeline));
    return <>
        {running || waiting ? <DownloadNote controls={controls} running={running} waiting={waiting}/>
            : setup?.description_error ? <p className="settings-note settings-note-error" role="alert">
                {setup.description_error} FreeMoCap tries again when you select this pipeline or start it.
            </p> : setup && setup.missing_files.length > 0 ? <Offer button="Download" onClick={get}>
                This pipeline needs {setup.missing_files.length} model files
                ({megabytes(setup.missing_bytes)}) from {setup.missing_hosts.join(', ')}.
                {' '}Licence: {[...new Set(setup.missing_files.map(file => file.licence ?? 'not known'))].join(', ')}.
            </Offer> : setup && showReady && <Offer>The model files are on this computer.</Offer>}
        {mine && download?.state === 'failed' && <p className="settings-note settings-note-error" role="alert">{downloadText(download, setup, trackingPipelines)}</p>}
        {error && <p className="settings-note settings-note-error" role="alert">{error}</p>}
    </>;
}

/** An execution provider that failed on this computer: it is stopped, or the user allowed it. */
function FailedProviderNote({provider, instead, run}: {provider: PipelineExecutionProvider; instead: string | null; run: DownloadControls['run']}) {
    const check = provider.can_check && <ButtonSm text="Check again" className="setting-action-button"
        onClick={() => void run(() => checkExecutionProvider(provider.key))}/>;
    return provider.stopped
        ? <Offer button="Use it anyway" onClick={() => void run(() => allowExecutionProvider(provider.key))} more={check}>
            {provider.stopped} {instead}
        </Offer>
        : <Offer button="Stop using it" onClick={() => void run(() => stopExecutionProvider(provider.key))} more={check}>{provider.warning}</Offer>;
}

/** What the chosen execution provider needs before it runs. `null` is Auto. */
export function ProviderNote({chosen, controls, showReady = false}: {
    chosen: string | null; controls: DownloadControls; showReady?: boolean;
}) {
    const {setup, download, run, start, queued, trackingPipelines} = controls;
    const row = (key: string | null) => setup?.execution_providers.find(provider => provider.key === key);
    const shown = row(chosen);
    const install = installableProvider(setup, chosen);
    const mine = download != null && download.kind !== 'model_files';
    const failed = [shown, chosen === null ? row(setup?.auto_stopped ?? null) : undefined, chosen === null ? row(setup?.auto ?? null) : undefined]
        .find(provider => provider?.stopped || provider?.warning);
    const running = mine && isDownloading(download);
    const waiting = queued === 'execution_provider';
    return <>
        {setup && chosen !== null && !shown && <p className="settings-note settings-note-error">{chosen} is not on this computer. Select another Execution Provider in the 2D tracking settings.</p>}
        {running || waiting ? <DownloadNote controls={controls} running={running} waiting={waiting}/>
            : install ? <Offer button="Install" onClick={() => void start(providerDownload(install.key))}>
                {chosen === null
                    ? `Tracking uses ${row(setup?.auto ?? null)?.label}. To use your graphics card, install ${install.label} (${megabytes(install.download_bytes)}).`
                    : `${install.label} is a download${install.download_bytes ? ` of ${megabytes(install.download_bytes)}` : ' by Windows, which gives no size'}. ${install.description}`}
                {install.licences.length > 0 && ' Licences: '}{install.licences.map((licence, index) => <span key={licence.url}>{index > 0 && ', '}
                    <a href={licence.url} target="_blank" rel="noreferrer">{licence.name}</a></span>)}
            </Offer> : showReady && (shown ?? row(setup?.auto ?? null))?.usable && <Offer>Tracking uses {(shown ?? row(setup?.auto ?? null))?.label}.</Offer>}
        {mine && download.state === 'failed' && <p className="settings-note settings-note-error" role="alert">{downloadText(download, setup, trackingPipelines)}</p>}
        {chosen === null && setup?.auto_note && <p className="settings-note">{setup.auto_note}</p>}
        {failed && !running && <FailedProviderNote provider={failed} instead={chosen === null ? setup!.auto_instead : failed.usable ? `Tracking uses it on ${failed.devices[0]?.name}.` : null} run={run}/>}
        {shown && !failed && !shown.usable && shown.installed !== false && (shown.experimental
            ? <Offer button="Use it" onClick={() => void run(() => allowExecutionProvider(shown.key))}>
                {`${shown.label} is experimental. ${shown.description}`}
            </Offer> : <p className="settings-note settings-note-error">{shown.reason}</p>)}
    </>;
}

interface PipelineRowsProps {
    selection: PipelineSelection;
    onChange: (selection: PipelineSelection) => void;
    context: 'posthoc' | 'realtime';
    controls: DownloadControls;
}

/** The rows of the new pipelines. Everything arrives through props. */
export function PipelineRows({selection, onChange, context, controls}: PipelineRowsProps) {
    const {setup, trackingPipelines} = controls;
    const offer = findPipeline(selection.pipeline, trackingPipelines);
    const providers = setup?.execution_providers ?? [];
    const row = (key: string | null) => providers.find(provider => provider.key === key);
    const chosen = selection.execution_provider;
    const used = row(chosen ?? setup?.auto ?? null);
    const devices = used?.devices ?? [];
    const option = (label: string, value: string) => ({label, value});
    const deviceLabel = ({key, name}: {key: string; name: string | null}) => name ?? key;
    // The server lists the cards in the order in which Auto prefers them.
    const autoDevice = used?.key === 'cpu' ? 'none, it uses the CPU' : devices.length ? deviceLabel(devices[0]) : null;
    const deviceOptions = [option(autoDevice ? `Auto (${autoDevice})` : 'Auto', AUTO), ...devices.map(device => option(deviceLabel(device), device.key))];
    const device = selection.device ?? null;
    if (device !== null && !devices.some(({key}) => key === device)) deviceOptions.push(
        option(setup ? `${device} (not available)` : device, device));
    const providerOptions = [option(setup ? `Auto (${row(setup.auto)?.label ?? setup.auto})` : 'Auto', AUTO),
        ...providers.map(provider => option(providerOptionLabel(provider), provider.key))];
    // A saved choice stays visible, also when this server does not have it.
    if (chosen !== null && !row(chosen)) providerOptions.push(option(setup ? `${chosen} (not on this computer)` : chosen, chosen));
    const precisions = setup?.precisions ?? [];
    const precisionOptions = precisions.length ? precisions.map(({key, label}) => option(label, key)) : [option('Auto', AUTO)];
    // Saves from before this setting have no precision.
    const precision = selection.precision ?? null;
    if (precision !== null && !precisions.some(({key}) => key === precision)) precisionOptions.push(
        option(setup ? `${precision.toUpperCase()} (not in this pipeline)` : precision.toUpperCase(), precision));

    return <>
        <SettingRow promoted={context === 'posthoc'} label="Pipeline" info={pipelineInfo(trackingPipelines)}
            control={<PipelineSelect value={selection.pipeline ?? offer?.key ?? pipelineLabel(null, trackingPipelines)}
                options={pipelineOptions(trackingPipelines, selection.pipeline, context)}
                onChange={pipeline => onChange({...selection, pipeline})}/>}/>

        <ModelFilesNote pipeline={selection.pipeline} controls={controls}/>

        {(setup?.uses_execution_provider ?? offer?.needs_execution_provider ?? true) && <>
            <SettingRow label="Execution Provider" info={PROVIDER_INFO}
                control={<SettingSelectInput label="Execution Provider" value={chosen ?? AUTO} options={providerOptions}
                    // Also one that is not installed: the start then asks for it.
                    onChange={key => onChange({...selection, execution_provider: key === AUTO ? null : key, device: null})}/>}/>
            <ProviderNote chosen={chosen} controls={controls}/>
            <SettingRow label="Graphics card" info={DEVICE_INFO}
                control={<SettingSelectInput label="Graphics card" value={device ?? AUTO} options={deviceOptions}
                    onChange={device => onChange({
                        // A graphics card belongs to one provider, so the choice of a card also fixes the provider.
                        ...selection, device: device === AUTO ? null : device,
                        execution_provider: device === AUTO ? selection.execution_provider : selection.execution_provider ?? setup!.auto,
                    })}/>}/>
            <SettingRow label="Precision" info={precisionInfo(precisions)}
                control={<SettingSelectInput label="Precision" value={precision ?? AUTO} options={precisionOptions}
                    onChange={value => onChange({...selection, precision: value === AUTO ? null : value})}/>}/>
            <SettingRow label="Confidence threshold" info={CONFIDENCE_INFO}
                control={<ValueSelector ariaLabel="Confidence threshold" value={selection.confidence_threshold} min={0} max={1} step={0.05}
                    unit="" onChange={confidence_threshold => onChange({...selection, confidence_threshold})}/>}/>
        </>}
    </>;
}

/** The switch between the two trackers, and the rows of the new one. The caller shows the legacy rows for `null`. */
export function PipelineSettingRows({selection, onChange, context}: {
    selection: PipelineSelection | null; onChange: (selection: PipelineSelection | null) => void; context: 'posthoc' | 'realtime';
}) {
    const controls = usePipelineSetup(selection?.pipeline ?? null, null, selection !== null);
    return <>
        <SettingRow label="Use legacy tracker" info={LEGACY_INFO}
            control={<SettingToggleSwitch label="Use legacy tracker" isToggled={selection === null}
                onToggle={legacy => onChange(legacy ? null : DEFAULT_PIPELINE_SELECTION)}/>}/>
        {selection && <PipelineRows selection={selection} onChange={onChange} context={context} controls={controls}/>}
    </>;
}
