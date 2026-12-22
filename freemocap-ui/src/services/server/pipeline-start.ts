import {requestPipelineSetup, type PipelineExecutionProvider, type PipelineSetup} from './pipeline-setup';
import {StartupStoppedError} from './startup-stopped';
import type {PipelineSelection} from '@/types/pipeline-selection';

const DECLINED_KEY = 'freemocap.declinedExecutionProvider';

export interface PipelineNeeds {
    /** Tracking cannot start before the user downloads or allows something. */
    required: boolean;
    /** A faster execution provider that the user can install, or start without. */
    offer: PipelineExecutionProvider | null;
}

export function pipelineNeeds(setup: PipelineSetup, {execution_provider: chosen}: PipelineSelection): PipelineNeeds {
    const row = (key: string | null) => setup.execution_providers.find(provider => provider.key === key);
    const provider = setup.uses_execution_provider && chosen !== null;
    return {
        required: setup.missing_description || setup.missing_files.length > 0 || (provider && !row(chosen)?.usable),
        offer: setup.uses_execution_provider && chosen === null ? row(setup.auto_install) ?? null : null,
    };
}

export interface PipelineStart {
    selection: PipelineSelection;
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

/** The user starts without this provider, so the next start does not ask about it again. */
export const declineOffer = (key: string) => localStorage.setItem(DECLINED_KEY, key);

/** Hold a start of tracking until its downloads are on the computer. Throws `StartupStoppedError` when the user cancels. */
export async function waitForPipelineDownloads(selection: PipelineSelection): Promise<void> {
    let setup: PipelineSetup;
    try {
        setup = await requestPipelineSetup(selection.pipeline);
    } catch {
        return; // This check never blocks a start: the start itself reports what is wrong.
    }
    const {required, offer} = pipelineNeeds(setup, selection);
    if (!required && (offer === null || localStorage.getItem(DECLINED_KEY) === offer.key)) return;
    waiting?.answer(false);
    const start = await new Promise<boolean>(resolve => show({selection, answer: value => {show(null); resolve(value);}}));
    if (!start) throw new StartupStoppedError('The start was cancelled.');
}
