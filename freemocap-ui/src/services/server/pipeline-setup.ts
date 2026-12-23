import {getDetailedErrorMessage} from '@/store/slices/thunk-helpers';
import type {PipelineName} from '@/types/pipeline-selection';
import {serverClient} from './sdk';

export interface PipelineExecutionProvider {
    key: string; label: string; description: string; usable: boolean; experimental: boolean;
    installed: boolean | null; blocked: boolean; reason: string | null; download_bytes: number;
    licences: {name: string; url: string}[]; devices: {key: string; name: string | null}[];
}

export interface PipelineDownload {
    kind: 'execution_provider' | 'model_files'; name: string;
    state: 'running' | 'cancelling' | 'done' | 'cancelled' | 'failed';
    phase: string | null; bytes_done: number; bytes_total: number | null; error: string | null;
}

export interface PipelineSetup {
    uses_execution_provider: boolean;
    precisions: string[];
    execution_providers: PipelineExecutionProvider[];
    auto: string; auto_install: string | null; auto_note: string | null;
    /** Why the pipeline file is absent; the server tries again on each request. */
    description_error: string | null;
    missing_files: {filename: string; model: string; bytes: number | null; licence: string | null}[];
    missing_bytes: number | null; missing_hosts: string[];
    download: PipelineDownload | null;
}

export type PipelineCommand = () => Promise<PipelineDownload | null | void>;

const JSON_HEADERS = {'Content-Type': 'application/json'};

async function read<T>(request: Promise<Response>): Promise<T> {
    const response = await request;
    if (!response.ok) throw new Error(await getDetailedErrorMessage(response));
    return response.status === 204 ? undefined as T : await response.json() as T;
}

export const requestPipelineSetup = (pipeline: PipelineName, signal?: AbortSignal) => read<PipelineSetup>(
    serverClient().responses.get_pipeline_setup_freemocap_onnx_pipelines_setup_get({query: {pipeline}, signal}));

export const requestPipelineDownload = (signal?: AbortSignal) => read<PipelineDownload | null>(
    serverClient().responses.get_pipeline_download_freemocap_onnx_pipelines_download_get({signal}));

export const cancelPipelineDownload = () => read<PipelineDownload | null>(
    serverClient().responses.cancel_pipeline_download_freemocap_onnx_pipelines_download_delete());

export const downloadModelFiles = (pipeline: PipelineName) => read<PipelineDownload>(
    serverClient().responses.download_pipeline_model_files_freemocap_onnx_pipelines_download_model_files_post(
        {headers: JSON_HEADERS, body: {pipeline}}));

export const installExecutionProvider = (key: string) => read<PipelineDownload>(
    serverClient().responses.download_pipeline_execution_provider_freemocap_onnx_pipelines_download_execution_provider_post(
        {headers: JSON_HEADERS, body: {execution_provider: key}}));

/** The user chose an experimental execution provider, or one that failed on this computer before. */
export const allowExecutionProvider = (key: string) => read<void>(
    serverClient().responses.allow_pipeline_execution_provider_freemocap_onnx_pipelines_allow_post(
        {headers: JSON_HEADERS, body: {execution_provider: key}}));

/** Why a live run does not use the provider that Auto selects; null when it does. */
export const requestTrackingNote = async (signal?: AbortSignal): Promise<string | null> => {
    const runs = await read<{models: {note?: string | null}[]}[]>(
        serverClient().responses.get_session_providers_freemocap_onnx_session_providers_get({signal}));
    return runs.flatMap(run => run.models).find(model => model.note)?.note ?? null;
};

export const isDownloading = (download: PipelineDownload | null): download is PipelineDownload =>
    download?.state === 'running' || download?.state === 'cancelling';

export const megabytes = (bytes: number | null): string =>
    bytes === null ? 'size not known' : bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
