import {useCallback, useEffect, useState} from 'react';
import {
    isDownloading, requestPipelineDownload, requestPipelineSetup, type PipelineCommand, type PipelineDownload,
    type PipelineSetup,
} from '@/services/server/pipeline-setup';
import {useAppSelector} from '@/store/hooks';
import {findPipeline} from '@/types/pipeline-selection';

const POLL_MS = 1000;

/** A download that starts when the running one ends: the server runs one at a time. */
export interface QueuedDownload {kind: PipelineDownload['kind']; command: PipelineCommand}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** What the connected server says about a pipeline; null is its default one. It is read again when a download ends. `first` is shown until the first answer. */
export function usePipelineSetup(pipeline: string | null, first: PipelineSetup | null = null, wanted = true) {
    const {isConnected, serverPid, trackingPipelines} = useAppSelector(state => state.connection);
    const [answer, setSetup] = useState<PipelineSetup | null>(null);
    const [current, setDownload] = useState<PipelineDownload | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [queued, setQueued] = useState<QueuedDownload | null>(null);
    const [revision, setRevision] = useState(0);
    const setup = answer ?? first;
    // A save in the pipeline editor changes the offer, and then also the files that the pipeline needs.
    const {version, problem, needs_download} = findPipeline(pipeline, trackingPipelines) ?? {};
    const download = answer ? current : current ?? first?.download ?? null;

    useEffect(() => {
        setSetup(null);
        setDownload(null);
        setError(null);
        setQueued(null);
    }, [pipeline, isConnected, serverPid]);

    useEffect(() => {
        if (!isConnected || !wanted) return;
        const controller = new AbortController();
        requestPipelineSetup(pipeline, controller.signal).then(result => {
            if (controller.signal.aborted) return;
            setSetup(result);
            setDownload(result.download);
        }).catch(reason => {
            if (!controller.signal.aborted) setError(message(reason));
        });
        return () => controller.abort();
    }, [pipeline, wanted, isConnected, serverPid, revision, version, problem, needs_download]);

    const failed = download?.state === 'failed';
    const downloading = isDownloading(download);
    useEffect(() => {
        if (!isConnected || !downloading) return;
        const controller = new AbortController();
        const timer = setInterval(() => {
            requestPipelineDownload(controller.signal).then(result => {
                if (controller.signal.aborted) return;
                setDownload(result);
                if (!isDownloading(result)) setRevision(value => value + 1);
            }).catch(() => {}); // the next poll, or a reconnect, reads it again
        }, POLL_MS);
        return () => {clearInterval(timer); controller.abort();};
    }, [isConnected, downloading]);

    /** Run a command of the user, show its error, and read the setup again. */
    const run = useCallback(async (command: PipelineCommand): Promise<boolean> => {
        setError(null);
        try {
            const result = await command();
            if (result) setDownload(result);
            setRevision(value => value + 1);
            return true;
        } catch (reason) {
            setError(message(reason));
            return false;
        }
    }, []);

    useEffect(() => {
        if (queued === null || downloading) return;
        setQueued(null);
        // After a failure the user decides first, so that its message stays on the screen.
        if (!failed) void run(queued.command);
    }, [queued, downloading, failed, run]);

    /** Start downloads in this order. They wait for a download that runs already. */
    const start = useCallback(async (first: QueuedDownload, second?: QueuedDownload) => {
        if (downloading) setQueued(first);
        else if (await run(first.command) && second) setQueued(second);
    }, [downloading, run]);
    const unqueue = useCallback(() => setQueued(null), []);

    return {setup, download, error, run, start, queued: queued?.kind ?? null, unqueue, trackingPipelines};
}
