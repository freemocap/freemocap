import {useSyncExternalStore} from 'react';
import ButtonSm from '@/components/ui-components/ButtonSm';
import {usePipelineSetup} from '@/hooks/usePipelineSetup';
import {isDownloading, type PipelineDownload, type PipelineSetup} from '@/services/server/pipeline-setup';
import {
    declineOffer, pipelineNeeds, subscribeToPipelineStart, waitingPipelineStart, type PipelineStart,
} from '@/services/server/pipeline-start';
import {pipelineLabel, type PipelineSelection} from '@/types/pipeline-selection';
import {ModelFilesNote, ProviderNote, type PipelineCommand} from './pipeline-setting-rows';
import TrackerSettingsDialog from './tracker-settings-dialog';

export function PipelineStartBody({selection, setup, download, error, run}: {
    selection: PipelineSelection; setup: PipelineSetup | null; download: PipelineDownload | null; error: string | null;
    run: (command: PipelineCommand) => void;
}) {
    const needs = setup && pipelineNeeds(setup, selection);
    return <>
        <p className="settings-note">{needs === null ? 'Reading what this computer has…'
            : needs.required ? `The ${pipelineLabel(selection.pipeline)} pipeline needs its downloads before tracking can start.${needs.offer ? ' The graphics card software is optional.' : ''}`
                : needs.offer ? 'Tracking is ready to start. It is faster with the software for your graphics card.'
                    : 'Everything is ready. Click Start.'}</p>
        <ModelFilesNote pipeline={selection.pipeline} setup={setup} download={download} error={error} run={run}/>
        {setup?.uses_execution_provider && <ProviderNote chosen={selection.execution_provider} setup={setup} download={download} run={run}/>}
    </>;
}

function WaitingStart({start: {selection, answer}}: {start: PipelineStart}) {
    const state = usePipelineSetup(selection.pipeline);
    const needs = state.setup && pipelineNeeds(state.setup, selection);
    return <TrackerSettingsDialog compact title="Downloads for tracking" onClose={() => answer(false)} footer={<>
        <ButtonSm text="Cancel" className="secondary" onClick={() => answer(false)}/>
        <ButtonSm text="Start" className="primary accent" textColor="text-white"
            disabled={needs === null || needs.required || isDownloading(state.download)} onClick={() => {
                if (needs?.offer) declineOffer(needs.offer.key);
                answer(true);
            }}/>
    </>}>
        <PipelineStartBody selection={selection} {...state}/>
    </TrackerSettingsDialog>;
}

/** Opens when a start of tracking waits for a download. */
export function PipelineStartDialog() {
    const start = useSyncExternalStore(subscribeToPipelineStart, waitingPipelineStart);
    return start && <WaitingStart start={start}/>;
}
