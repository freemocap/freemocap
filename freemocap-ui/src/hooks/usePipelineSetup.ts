import {useCallback, useEffect, useState} from 'react';
import {
    isDownloading, requestPipelineDownload, requestPipelineSetup, type PipelineDownload, type PipelineSetup,
} from '@/services/server/pipeline-setup';
import {useAppSelector} from '@/store/hooks';
import type {PipelineName} from '@/types/pipeline-selection';

const POLL_MS = 1000;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** What the connected server says about a pipeline. It is read again when a download ends. */
export function usePipelineSetup(pipeline: PipelineName | null) {
    const {isConnected, serverPid} = useAppSelector(state => state.connection);
    const [setup, setSetup] = useState<PipelineSetup | null>(null);
    const [download, setDownload] = useState<PipelineDownload | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [revision, setRevision] = useState(0);

    useEffect(() => {
        setSetup(null);
        setDownload(null);
        setError(null);
    }, [pipeline, isConnected, serverPid]);

    useEffect(() => {
        if (!isConnected || pipeline === null) return;
        const controller = new AbortController();
        requestPipelineSetup(pipeline, controller.signal).then(result => {
            if (controller.signal.aborted) return;
            setSetup(result);
            setDownload(result.download);
        }).catch(reason => {
            if (!controller.signal.aborted) setError(message(reason));
        });
        return () => controller.abort();
    }, [pipeline, isConnected, serverPid, revision]);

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
    const run = useCallback(async (command: () => Promise<PipelineDownload | null | void>) => {
        setError(null);
        try {
            const result = await command();
            if (result) setDownload(result);
            setRevision(value => value + 1);
        } catch (reason) {
            setError(message(reason));
        }
    }, []);

    return {setup, download, error, run};
}
