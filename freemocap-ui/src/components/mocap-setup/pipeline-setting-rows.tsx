// The rows that choose a SkellyTracker pipeline, for the realtime and the posthoc tracking settings.
import {useEffect, useState, type ReactNode} from 'react';
import SettingRow from '@/components/common/settings-layout/setting-row';
import SettingSelectInput from '@/components/common/settings-layout/setting-select-input';
import SettingToggleSwitch from '@/components/common/settings-layout/setting-toggle-switch';
import ButtonSm from '@/components/ui-components/ButtonSm';
import ValueSelector from '@/components/ui-components/ValueSelector';
import {usePipelineSetup, type QueuedDownload} from '@/hooks/usePipelineSetup';
import {
    allowExecutionProvider, cancelPipelineDownload, downloadModelFiles, installExecutionProvider, isDownloading, megabytes,
    type PipelineDownload, type PipelineExecutionProvider, type PipelineSetup,
} from '@/services/server/pipeline-setup';
import {forgetDeclinedOffer} from '@/services/server/pipeline-start';
import {DEFAULT_PIPELINE_SELECTION, PIPELINE_OPTIONS, pipelineLabel, type PipelineName, type PipelineSelection} from '@/types/pipeline-selection';
import {CONFIDENCE_INFO} from './detector-setting-rows';

const LEGACY_INFO = {
    title: 'Use legacy tracker',
    text: <>
        <p>Track with the earlier version of SkellyTracker and its own settings.</p>
        <p><em>DLC models run only on the legacy tracker.</em></p>
    </>,
};

const PIPELINE_INFO = {
    title: 'Pipeline',
    text: <>
        <p><strong>Standard</strong> — body, hands and face. The best choice for most recordings.</p>
        <p><strong>High-res</strong> — the same points from a larger image of the person: more accurate, and slower.</p>
        <p><strong>MediaPipe</strong> — body, hands and face with the models of Google. It runs on the CPU.</p>
        <p><strong>Hands only</strong> — up to two hands, in real-time processing only. It runs on the CPU.</p>
        <p><strong>Experimental</strong> — Standard with RF-DETR of Roboflow to find the person. For tests, not for recordings that matter.</p>
    </>,
};

const PROVIDER_INFO = {
    title: 'Execution provider',
    text: <>
        <p>The software that runs the tracking models on your graphics card or CPU.</p>
        <p><strong>Auto</strong> selects the fastest one that is installed.</p>
    </>,
};

const DEVICE_INFO = {
    title: 'Graphics card',
    text: 'The graphics card that runs the tracking models. Auto selects the one with the most memory.',
};

const AUTO = 'auto';

function providerOptionLabel(provider: PipelineExecutionProvider): string {
    const note = provider.installed === false ? 'not installed' : provider.blocked ? 'stopped after a failure'
        : provider.experimental ? 'experimental' : !provider.usable ? 'not available' : '';
    return note ? `${provider.label} (${note})` : provider.label;
}

/** What the download is doing, for the user. */
export function downloadText(download: PipelineDownload, setup: PipelineSetup | null): string {
    const name = download.kind === 'model_files' ? `the ${pipelineLabel(download.name as PipelineName)} model files`
        : setup?.execution_providers.find(row => row.key === download.name)?.label ?? download.name;
    if (download.state === 'failed') return `The download of ${name} failed: ${download.error}`;
    if (download.state === 'cancelling') return `Stopping the download of ${name}…`;
    if (download.phase !== null && download.phase !== 'download') return `Installing ${name}…`;
    const total = download.bytes_total ? ` of ${megabytes(download.bytes_total)}` : '';
    return `Downloading ${name}: ${megabytes(download.bytes_done)}${total}`;
}

/** The state of the downloads, and the commands that change it. */
export type DownloadControls = Pick<ReturnType<typeof usePipelineSetup>, 'setup' | 'download' | 'error' | 'run' | 'start' | 'queued' | 'unqueue'>;

export const modelFilesDownload = (pipeline: PipelineName): QueuedDownload =>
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

function Offer({children, button, onClick}: {children: ReactNode; button?: string; onClick?: () => void}) {
    return <div className="settings-note settings-note-dismissable settings-note-offer" role="status">
        <span>{children}</span>
        {button && <ButtonSm text={button} className="setting-action-button" onClick={onClick}/>}
    </div>;
}

/** The running or waiting download of one kind, or how it failed. */
function DownloadNote({controls: {setup, download, run, unqueue}, running, waiting}: {
    controls: DownloadControls; running: boolean; waiting: boolean;
}) {
    if (running) return <Offer button="Cancel" onClick={() => void run(cancelPipelineDownload)}>{downloadText(download!, setup)}</Offer>;
    if (waiting) return <Offer button="Cancel" onClick={unqueue}>Waiting for the other download to end…</Offer>;
    return null;
}

/** The model files that a pipeline still needs. `showReady` keeps a line when nothing is missing. */
export function ModelFilesNote({pipeline, controls, showReady = false}: {
    pipeline: PipelineName; controls: DownloadControls; showReady?: boolean;
}) {
    const {setup, download, error, start, queued} = controls;
    // A pipeline with no provider section shows each download here.
    const mine = download?.kind === 'model_files' || setup?.uses_execution_provider === false;
    const running = mine && isDownloading(download);
    const waiting = queued === 'model_files';
    const get = () => void start(modelFilesDownload(pipeline));
    return <>
        {running || waiting ? <DownloadNote controls={controls} running={running} waiting={waiting}/>
            : setup?.missing_description ? <Offer button="Get description" onClick={get}>
                The description of this pipeline is not on this computer. Get it from huggingface.co (less than 1 MB) to see the size and the licence of its model files.
            </Offer> : setup && setup.missing_files.length > 0 ? <Offer button="Download" onClick={get}>
                This pipeline needs {setup.missing_files.length} model files
                ({megabytes(setup.missing_bytes)}) from {setup.missing_hosts.join(', ')}.
                {' '}Licence: {[...new Set(setup.missing_files.map(file => file.licence ?? 'not known'))].join(', ')}.
            </Offer> : setup && showReady && <Offer>The model files are on this computer.</Offer>}
        {mine && download?.state === 'failed' && <p className="settings-note settings-note-error" role="alert">{downloadText(download, setup)}</p>}
        {error && <p className="settings-note settings-note-error" role="alert">{error}</p>}
    </>;
}

/** What the chosen execution provider needs before it runs. `null` is Auto. */
export function ProviderNote({chosen, controls, onWant, showReady = false}: {
    chosen: string | null; controls: DownloadControls; onWant?: (key: string) => void; showReady?: boolean;
}) {
    const {setup, download, run, start, queued} = controls;
    const row = (key: string | null) => setup?.execution_providers.find(provider => provider.key === key);
    const shown = row(chosen);
    const install = installableProvider(setup, chosen);
    const mine = download?.kind === 'execution_provider';
    const running = mine && isDownloading(download);
    const waiting = queued === 'execution_provider';
    return <>
        {setup && chosen !== null && !shown && <p className="settings-note settings-note-error">{chosen} is not on this computer. Select another execution provider in the 2D tracking settings.</p>}
        {running || waiting ? <DownloadNote controls={controls} running={running} waiting={waiting}/>
            : install ? <Offer button="Install" onClick={() => {
                if (chosen !== null) onWant?.(chosen);
                void start(providerDownload(install.key));
            }}>
                {chosen === null
                    ? `Tracking uses ${row(setup?.auto ?? null)?.label}. To use your graphics card, install ${install.label} (${megabytes(install.download_bytes)}).`
                    : `${install.label} is a download of ${megabytes(install.download_bytes)}. ${install.description}`}
                {' '}Licences: {install.licences.map((licence, index) => <span key={licence.url}>{index > 0 && ', '}
                    <a href={licence.url} target="_blank" rel="noreferrer">{licence.name}</a></span>)}
            </Offer> : showReady && (shown ?? row(setup?.auto ?? null))?.usable && <Offer>Tracking uses {(shown ?? row(setup?.auto ?? null))?.label}.</Offer>}
        {mine && download.state === 'failed' && <p className="settings-note settings-note-error" role="alert">{downloadText(download, setup)}</p>}
        {chosen === null && setup?.auto_note && <p className="settings-note">{setup.auto_note}</p>}
        {shown && !shown.usable && shown.installed !== false && (shown.blocked || shown.experimental
            ? <Offer button="Use it" onClick={() => {
                onWant?.(shown.key);
                void run(() => allowExecutionProvider(shown.key));
            }}>
                {shown.blocked ? `${shown.label} failed on this computer, so it is stopped.`
                    : `${shown.label} is experimental. ${shown.description}`}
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
    const {setup} = controls;
    // A provider that must be installed or allowed first. The running selection changes when it is usable.
    const [wanted, setWanted] = useState<string | null>(null);
    const providers = setup?.execution_providers ?? [];
    const row = (key: string | null) => providers.find(provider => provider.key === key);
    const wantedIsUsable = row(wanted)?.usable ?? false;
    useEffect(() => {
        if (wanted === null || !wantedIsUsable) return;
        setWanted(null);
        onChange({...selection, execution_provider: wanted, device: null});
    }, [wanted, wantedIsUsable, onChange, selection]);

    const chosen = wanted ?? selection.execution_provider;
    const shown = row(chosen);
    const devices = row(selection.execution_provider ?? setup?.auto ?? null)?.devices ?? [];
    const chooseProvider = (key: string) => {
        const provider = row(key);
        if (key === AUTO || provider?.usable || !provider) {
            setWanted(null);
            onChange({...selection, execution_provider: key === AUTO ? null : key, device: null});
        } else setWanted(key);
    };
    const option = (label: string, value: string) => ({label, value});
    const providerOptions = [option(setup ? `Auto (${row(setup.auto)?.label ?? setup.auto})` : 'Auto', AUTO),
        ...providers.map(provider => option(providerOptionLabel(provider), provider.key))];
    // A saved choice stays visible, also when this server does not have it.
    if (chosen !== null && !shown) providerOptions.push(option(setup ? `${chosen} (not on this computer)` : chosen, chosen));

    return <>
        <SettingRow promoted={context === 'posthoc'} label="Pipeline" info={PIPELINE_INFO}
            control={<SettingSelectInput label="Pipeline" value={selection.pipeline}
                options={context === 'posthoc' ? PIPELINE_OPTIONS.filter(item => item.value !== 'hands') : PIPELINE_OPTIONS}
                onChange={(pipeline: PipelineName) => onChange({...selection, pipeline})}/>}/>

        <ModelFilesNote pipeline={selection.pipeline} controls={controls}/>

        {(setup?.uses_execution_provider ?? !['mediapipe', 'hands'].includes(selection.pipeline)) && <>
            <SettingRow label="Execution provider" info={PROVIDER_INFO}
                control={<SettingSelectInput label="Execution provider" value={chosen ?? AUTO} options={providerOptions}
                    onChange={chooseProvider}/>}/>
            <ProviderNote chosen={chosen} controls={controls} onWant={setWanted}/>
            {devices.length > 1 && <SettingRow label="Graphics card" info={DEVICE_INFO}
                control={<SettingSelectInput label="Graphics card" value={selection.device ?? AUTO}
                    options={[option('Auto', AUTO), ...devices.map(device => option(device.name ?? device.key, device.key))]}
                    onChange={device => onChange({
                        // A graphics card belongs to one provider, so the choice of a card also fixes the provider.
                        ...selection, device: device === AUTO ? null : device,
                        execution_provider: device === AUTO ? selection.execution_provider : selection.execution_provider ?? setup!.auto,
                    })}/>}/>}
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
    const controls = usePipelineSetup(selection?.pipeline ?? null);
    return <>
        <SettingRow label="Use legacy tracker" info={LEGACY_INFO}
            control={<SettingToggleSwitch label="Use legacy tracker" isToggled={selection === null}
                onToggle={legacy => onChange(legacy ? null : DEFAULT_PIPELINE_SELECTION)}/>}/>
        {selection && <PipelineRows selection={selection} onChange={onChange} context={context} controls={controls}/>}
    </>;
}
