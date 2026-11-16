import {create} from 'zustand';
import {temporal} from 'zundo';
import {newPipeline, type PipelineConfig} from './pipeline-model';

export type Selection = {kind: 'node' | 'edge'; id: string} | null;

interface EditorState {
    config: PipelineConfig;
    /** The name the file was opened or last saved as; null for a new or a catalog pipeline. */
    fileName: string | null;
    handle: FileSystemFileHandle | null;
    /** The opened file had comments, which saving drops. */
    hadComments: boolean;
    /** Node positions on the canvas. Not saved: Tracker's config refuses unknown keys. */
    positions: Record<string, {x: number; y: number}>;
    selection: Selection;
    edit: (change: (config: PipelineConfig) => PipelineConfig) => void;
    open: (config: PipelineConfig, file?: {fileName: string; handle: FileSystemFileHandle | null; hadComments: boolean}) => void;
    saved: (fileName: string, handle: FileSystemFileHandle | null) => void;
    move: (id: string, position: {x: number; y: number}) => void;
    select: (selection: Selection) => void;
}

export const useEditor = create<EditorState>()(temporal(set => ({
    config: newPipeline(),
    fileName: null,
    handle: null,
    hadComments: false,
    positions: {},
    selection: null,
    edit: change => set(state => ({config: change(state.config)})),
    open: (config, file) => {
        set({config, fileName: file?.fileName ?? null, handle: file?.handle ?? null, hadComments: file?.hadComments ?? false,
            positions: {}, selection: null});
        useEditor.temporal.getState().clear();
    },
    saved: (fileName, handle) => set({fileName, handle, hadComments: false}),
    move: (id, position) => set(state => ({positions: {...state.positions, [id]: position}})),
    select: selection => set({selection}),
}), {
    // Undo covers the config only; moving, selecting and file state are not edits [@zundoReadme].
    partialize: state => ({config: state.config}),
    equality: (a, b) => a.config === b.config,
    limit: 200,
}));
