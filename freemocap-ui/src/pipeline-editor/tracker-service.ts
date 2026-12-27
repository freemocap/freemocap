// Tracker's catalogs and load checks, read through the server. The page reconciles to the latest
// answers: a failure schedules a retry, and the first answer after a failure refetches the catalogs,
// so a server restart recovers without a page refresh.
import {useCallback, useEffect, useRef, useState} from 'react';
import type {OperationData} from '@freemocap/client/http';
import {serverClient} from '@/services/server/sdk';
import type {NodeType, PipelineConfig, PipelineFormat} from './pipeline-model';

export type PipelineModel = OperationData<'tracker_list_models'>[number];
export type PipelineOffer = OperationData<'tracker_list_pipelines'>[number];
export type PipelineConfigCheck = OperationData<'tracker_check_pipeline_config'>;

export interface Catalog {types: NodeType[]; format: PipelineFormat; models: PipelineModel[]; pipelines: PipelineOffer[]}

const RETRY_MS = 3000;
const CHECK_DELAY_MS = 400;

export async function fetchCatalog(signal?: AbortSignal): Promise<Catalog> {
    const client = serverClient().operations;
    const [types, format, models, pipelines] = await Promise.all([
        client.tracker_list_node_types({signal}), client.tracker_get_pipeline_format({signal}), client.tracker_list_models({signal}),
        client.tracker_list_pipelines({signal})]);
    return {types: types.data, format: format.data as PipelineFormat, models: models.data, pipelines: pipelines.data};
}

/** A pipeline for the editor: a file of the user, or a copy of each other pipeline. */
export const openPipeline = async (key: string) => {
    const {config, file_sha256, has_comments} = (await serverClient().operations.tracker_open_pipeline({path: {key}})).data;
    return {config: config as unknown as PipelineConfig, sha256: file_sha256, hadComments: has_comments};
};

/** Save into the user's pipelines. `replaces` is the hash of the file that the user means to replace. */
export const savePipeline = async (config: PipelineConfig, replaces: string | null) =>
    (await serverClient().operations.tracker_save_pipeline({body: {config: config as unknown as Record<string, unknown>, replaces}})).data;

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
