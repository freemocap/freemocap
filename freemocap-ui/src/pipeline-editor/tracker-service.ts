// Tracker's catalogs and load checks, read through the server. The page reconciles to the latest
// answers: a failure schedules a retry, and the first answer after a failure refetches the catalogs,
// so a server restart recovers without a page refresh.
import {useCallback, useEffect, useRef, useState} from 'react';
import type {OperationData} from '@freemocap/client/http';
import {serverClient} from '@/services/server/sdk';
import type {NodeType, PipelineConfig} from './pipeline-model';

export type DetectorEntry = OperationData<'tracker_list_detectors'>[number];
export type PipelineEntry = OperationData<'tracker_list_pipelines'>[number];
export type PipelineConfigCheck = OperationData<'tracker_check_pipeline_config'>;

export interface Catalog {types: NodeType[]; detectors: DetectorEntry[]; pipelines: PipelineEntry[]}

const RETRY_MS = 3000;
const CHECK_DELAY_MS = 400;

export async function fetchCatalog(signal?: AbortSignal): Promise<Catalog> {
    const client = serverClient().operations;
    const [types, detectors, pipelines] = await Promise.all([
        client.tracker_list_node_types({signal}), client.tracker_list_detectors({signal}), client.tracker_list_pipelines({signal})]);
    return {types: types.data, detectors: detectors.data, pipelines: pipelines.data};
}

export const fetchPipelineConfig = async (key: string) =>
    (await serverClient().operations.tracker_get_pipeline_config({path: {key}})).data as unknown as PipelineConfig;

/** The catalogs, retried until the server answers. `refresh` fetches them again. */
export function useTrackerCatalog() {
    const [catalog, setCatalog] = useState<Catalog | null>(null);
    const [attempt, setAttempt] = useState(0);
    const refresh = useCallback(() => setAttempt(value => value + 1), []);
    useEffect(() => {
        const abort = new AbortController();
        let retry: ReturnType<typeof setTimeout> | undefined;
        fetchCatalog(abort.signal).then(setCatalog, () => {
            if (!abort.signal.aborted) retry = setTimeout(refresh, RETRY_MS);
        });
        return () => {abort.abort(); clearTimeout(retry);};
    }, [attempt, refresh]);
    return {catalog, refresh};
}

export type CheckState = {status: 'waiting'} | {status: 'unreachable'} | {status: 'checked'; result: PipelineConfigCheck};

/** Tracker's load checks of `config`, run after each pause in editing. Only the newest request's answer is kept. */
export function useTrackerCheck(config: PipelineConfig, onReconnect: () => void): CheckState {
    const [state, setState] = useState<CheckState>({status: 'waiting'});
    const [attempt, setAttempt] = useState(0);
    const unreachable = useRef(false);
    useEffect(() => {
        const abort = new AbortController();
        let retry: ReturnType<typeof setTimeout> | undefined;
        const timer = setTimeout(() => {
            serverClient().operations.tracker_check_pipeline_config({body: config as unknown as Record<string, unknown>, signal: abort.signal})
                .then(response => {
                    if (unreachable.current) onReconnect();
                    unreachable.current = false;
                    setState({status: 'checked', result: response.data});
                }, () => {
                    if (abort.signal.aborted) return;
                    unreachable.current = true;
                    setState({status: 'unreachable'});
                    retry = setTimeout(() => setAttempt(value => value + 1), RETRY_MS);
                });
        }, CHECK_DELAY_MS);
        return () => {abort.abort(); clearTimeout(timer); clearTimeout(retry);};
    }, [config, attempt, onReconnect]);
    return state;
}
