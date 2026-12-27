import {create} from 'zustand';
import {temporal} from 'zundo';
import {NO_FORMAT, type PipelineConfig} from './pipeline-model';

export type Selection = {kind: 'node' | 'edge'; id: string} | null;

interface EditorState {
    config: PipelineConfig;
    /** The config as it was opened, saved or exported last: another `config` is unsaved work. Undo gives the same object back. */
    kept: PipelineConfig;
    /** The file it was opened from; null for a new or a catalog pipeline. */
    fileName: string | null;
    /** The hash of the user's saved file that this window opened or wrote: a save may replace that content without a question. */
    sha256: string | null;
    /** The opened file had comments, which saving drops. */
    hadComments: boolean;
    /** Node positions on the canvas. Not saved: Tracker's config refuses unknown keys. */
    positions: Record<string, {x: number; y: number}>;
    selection: Selection;
    edit: (change: (config: PipelineConfig) => PipelineConfig) => void;
    open: (config: PipelineConfig, file?: {fileName?: string; sha256?: string | null; hadComments?: boolean}) => void;
    /** `config` is what the file holds now; the user can have changed the pipeline since. */
    saved: (config: PipelineConfig, sha256: string) => void;
    exported: (config: PipelineConfig) => void;
    move: (id: string, position: {x: number; y: number}) => void;
    select: (selection: Selection) => void;
}

/** Shown until the server gives the empty pipeline of the format. */
export const EMPTY = NO_FORMAT.new_pipeline as unknown as PipelineConfig;

export const useEditor = create<EditorState>()(temporal(set => ({
    config: EMPTY,
    kept: EMPTY,
    fileName: null,
    sha256: null,
    hadComments: false,
    positions: {},
    selection: null,
    edit: change => set(state => ({config: change(state.config)})),
    open: (config, file) => {
        set({config, kept: config, fileName: file?.fileName ?? null, sha256: file?.sha256 ?? null, hadComments: file?.hadComments ?? false,
            positions: {}, selection: null});
        useEditor.temporal.getState().clear();
    },
    saved: (config, sha256) => set({kept: config, sha256, fileName: null, hadComments: false}),
    exported: config => set({kept: config}),
    move: (id, position) => set(state => ({positions: {...state.positions, [id]: position}})),
    select: selection => set({selection}),
}), {
    // Undo covers the config only; moving, selecting and file state are not edits [@zundoReadme].
    partialize: state => ({config: state.config}),
    equality: (a, b) => a.config === b.config,
    limit: 200,
}));
