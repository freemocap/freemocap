import {isDownloading, requestPipelineSetup, type PipelineDownload, type PipelineExecutionProvider, type PipelineSetup} from './pipeline-setup';
import {StartupStoppedError} from './startup-stopped';
import type {PipelineSelection} from '@/types/pipeline-selection';

const DECLINED_KEY = 'freemocap.declinedExecutionProvider';

export interface PipelineNeeds {
    /** Tracking cannot start before the user downloads or allows something. */
    required: boolean;
    /** A faster execution provider that the user can install, or start without. */
    offer: PipelineExecutionProvider | null;
    /** The execution provider for this choice is being installed or tested now. */
    installing: boolean;
}

export function pipelineNeeds(setup: PipelineSetup, {execution_provider: chosen}: PipelineSelection): PipelineNeeds {
    const row = (key: string | null) => setup.execution_providers.find(provider => provider.key === key);
    const provider = setup.uses_execution_provider && chosen !== null;
    const {download} = setup;
    return {
        required: setup.description_error !== null || setup.missing_files.length > 0 || (provider && !row(chosen)?.usable),
        offer: setup.uses_execution_provider && chosen === null ? row(setup.auto_install) ?? null : null,
        installing: setup.uses_execution_provider && isDownloading(download) && download?.kind !== 'model_files'
            && (chosen === null || chosen === download.name),
    };
}

export interface PipelineStart {
    selection: PipelineSelection;
    /** What the server said when the start had to wait. */
    setup: PipelineSetup;
    answer: (start: boolean) => void;
}

let waiting: PipelineStart | null = null;
const listeners = new Set<() => void>();
const show = (next: PipelineStart | null) => {
    waiting = next;
    listeners.forEach(listener => listener());
};
export const waitingPipelineStart = () => waiting;
export const subscribeToPipelineStart = (listener: () => void) => {
    listeners.add(listener);
    return () => {listeners.delete(listener);};
};

/** The user starts without this provider, so the next start does not ask about it again. A stopped or failed install is no refusal. */
export const declineOffer = (key: string, last: PipelineDownload | null) => {
    if (last?.kind !== 'execution_provider' || last.name !== key) localStorage.setItem(DECLINED_KEY, key);
};
/** The user wants an execution provider after all. */
export const forgetDeclinedOffer = () => localStorage.removeItem(DECLINED_KEY);

/** Hold a start of tracking until its downloads are on the computer. Throws `StartupStoppedError` when the user cancels. */
export async function waitForPipelineDownloads(selection: PipelineSelection): Promise<void> {
    let setup: PipelineSetup;
    try {
        setup = await requestPipelineSetup(selection.pipeline);
    } catch {
        return; // This check never blocks a start: the start itself reports what is wrong.
    }
    const {required, offer, installing} = pipelineNeeds(setup, selection);
    if (!required && !installing && (offer === null || localStorage.getItem(DECLINED_KEY) === offer.key)) return;
    waiting?.answer(false);
    const start = await new Promise<boolean>(resolve => show({selection, setup, answer: value => {show(null); resolve(value);}}));
    if (!start) throw new StartupStoppedError('The start was cancelled.');
}
