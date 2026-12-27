import {useSyncExternalStore} from 'react';
import ButtonSm from '@/components/ui-components/ButtonSm';
import {usePipelineSetup} from '@/hooks/usePipelineSetup';
import {cancelPipelineDownload, isDownloading, megabytes} from '@/services/server/pipeline-setup';
import {
    declineOffer, pipelineNeeds, subscribeToPipelineStart, waitingPipelineStart, type PipelineStart,
} from '@/services/server/pipeline-start';
import {pipelineLabel, type PipelineSelection} from '@/types/pipeline-selection';
import {
    installableProvider, modelFilesDownload, ModelFilesNote, providerDownload, ProviderNote, type DownloadControls,
} from './pipeline-setting-rows';
import TrackerSettingsDialog from './tracker-settings-dialog';

interface PipelineStartProps {selection: PipelineSelection; controls: DownloadControls}

export function PipelineStartBody({selection, controls}: PipelineStartProps) {
    const {setup, download, queued, trackingPipelines} = controls;
    const needs = setup && pipelineNeeds(setup, selection);
    return <>
        <p className="settings-note">{needs === null ? 'Reading what this computer has…'
            : setup?.description_error ? `The ${pipelineLabel(selection.pipeline, trackingPipelines)} pipeline cannot start.`
            : needs.required ? `The ${pipelineLabel(selection.pipeline, trackingPipelines)} pipeline needs its downloads before tracking can start.${needs.offer ? ' The graphics card software is optional.' : ''}`
                : isDownloading(download) || queued ? 'You can start when the downloads end.'
                    : needs.offer ? 'Tracking is ready to start. It is faster with the software for your graphics card.'
                        : 'Everything is ready. Click Start.'}</p>
        <ModelFilesNote showReady pipeline={selection.pipeline} controls={controls}/>
        {setup?.uses_execution_provider && <ProviderNote showReady chosen={selection.execution_provider} controls={controls}/>}
    </>;
}

/** One click for the model files and the execution provider, while both are missing and nothing runs. */
export function DownloadBothButton({selection, controls: {setup, download, queued, start}}: PipelineStartProps) {
    const provider = setup?.uses_execution_provider ? installableProvider(setup, selection.execution_provider) : undefined;
    if (!setup?.missing_files.length || !provider || isDownloading(download) || queued) return null;
    const bytes = setup.missing_bytes === null ? null : setup.missing_bytes + provider.download_bytes;
    return <ButtonSm text={`Download and install both (${provider.download_bytes ? '' : 'more than '}${megabytes(bytes)})`} className="secondary"
        onClick={() => void start(modelFilesDownload(selection.pipeline), providerDownload(provider.key))}/>;
}

function WaitingStart({start: {selection, setup, answer}}: {start: PipelineStart}) {
    const controls = usePipelineSetup(selection.pipeline, setup);
    const needs = controls.setup && pipelineNeeds(controls.setup, selection);
    const cancel = () => {
        controls.unqueue();
        if (isDownloading(controls.download)) void controls.run(cancelPipelineDownload);
        answer(false);
    };
    return <TrackerSettingsDialog compact title="Downloads for tracking" onClose={cancel} footer={<>
        <ButtonSm text="Cancel" className="secondary" onClick={cancel}/>
        <DownloadBothButton selection={selection} controls={controls}/>
        <ButtonSm text="Start" className="primary accent" textColor="text-white"
            disabled={needs === null || needs.required || isDownloading(controls.download) || controls.queued !== null} onClick={() => {
                if (needs?.offer) declineOffer(needs.offer.key, controls.download);
                answer(true);
            }}/>
    </>}>
        <PipelineStartBody selection={selection} controls={controls}/>
    </TrackerSettingsDialog>;
}

/** Opens when a start of tracking waits for a download. */
export function PipelineStartDialog() {
    const start = useSyncExternalStore(subscribeToPipelineStart, waitingPipelineStart);
    return start && <WaitingStart start={start}/>;
}
