import {type DragEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import clsx from 'clsx';
import {
    type Connection, type IsValidConnection, type OnDelete, type OnEdgesChange, type OnNodesChange, ReactFlow,
    ReactFlowProvider, useReactFlow, useViewport,
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import '@/components/processing-graph/processing-graph.css';
import '@/components/mocap-setup/mocap-processing.css';
import './pipeline-editor.css';
import ButtonSm from '@/components/ui-components/ButtonSm';
import TrackerSettingsDialog from '@/components/mocap-setup/tracker-settings-dialog';
import {EMPTY, useEditor} from './editor-store';
import {type CardNode, layoutEdges, OUTPUTS_ID, toFlow, type Wire} from './flow-graph';
import {layoutGraph} from './graph-layout';
import Inspector from './Inspector';
import NodeCard from './NodeCard';
import {
    addNode, connect, disconnect, type Grammar, NO_FORMAT, type NodeType, parsePipelineYaml, pipelineFileName, type PipelineConfig, type Problem,
    refType, removeNode, setOutput, toPipelineYaml, typesByName, uniqueId, wouldCycle,
} from './pipeline-model';
import {type Catalog, type CheckState, openPipeline, savePipeline, useTrackerCatalog, useTrackerCheck} from './tracker-service';

const NODE_TYPES = {card: NodeCard};
const DRAG_TYPE = 'application/x-pipeline-node-type';
const YAML_FILE = {description: 'Pipeline config', accept: {'application/yaml': ['.yaml', '.yml', '.json']}};

type FilePickerWindow = Window & {
    showOpenFilePicker?: (options: object) => Promise<FileSystemFileHandle[]>;
    showSaveFilePicker?: (options: object) => Promise<FileSystemFileHandle>;
};
const picker = window as FilePickerWindow;

/** A question before an action that the user cannot undo. */
interface Question {title: string; text: string; action: string; onYes: () => void}

function useUndoKeys() {
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement;
            if (!(event.ctrlKey || event.metaKey) || target.closest('input, textarea, select')) return;
            const key = event.key.toLowerCase();
            const history = useEditor.temporal.getState();
            if (key === 'z' && !event.shiftKey) history.undo();
            else if (key === 'y' || (key === 'z' && event.shiftKey)) history.redo();
            else return;
            event.preventDefault();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);
}

function Palette({types, onAdd}: {types: NodeType[]; onAdd: (type: NodeType) => void}) {
    const [filter, setFilter] = useState('');
    const shown = types.filter(type => type.type.includes(filter.trim().toLowerCase()));
    return <nav className="mp-outline" aria-label="Node types">
        <span className="mp-outline-heading">Node types</span>
        <input className="setting-text-input" placeholder="Search node types" aria-label="Search node types"
            value={filter} onChange={event => setFilter(event.target.value)}/>
        {!types.length && <p className="pe-note">Waiting for the node types from the FreeMoCap server…</p>}
        {shown.map(type => <button key={type.type} type="button" className="mp-outline-link pe-palette-item" draggable
            title="Click to add, or drag onto the canvas"
            onDragStart={event => event.dataTransfer.setData(DRAG_TYPE, type.type)} onClick={() => onAdd(type)}>
            <strong>{type.type}</strong>
            <small>{type.inputs.map(port => port.port_types.join('|')).join(', ') || 'no inputs'} → {type.outputs.map(port => port.port_types.join('|')).join(', ')}</small>
        </button>)}
    </nav>;
}

function Canvas({grammar, problems, catalogReady}: {grammar: Grammar; problems: Problem[]; catalogReady: boolean}) {
    const config = useEditor(state => state.config);
    const positions = useEditor(state => state.positions);
    const selection = useEditor(state => state.selection);
    const {edit, move, select} = useEditor.getState();
    const flow = useReactFlow();
    const {types, format} = grammar;
    const {nodes, edges} = useMemo(() => toFlow(config, grammar, problems, catalogReady), [config, grammar, problems, catalogReady]);

    // Cards without a position get one from the layout; moved cards keep theirs.
    useEffect(() => {
        if (nodes.every(node => positions[node.id])) return;
        const auto = layoutGraph(nodes.map(node => ({id: node.id,
            ports: node.data.inputs.length + node.data.outputs.length + (node.data.detail ? 1 : 0)})), layoutEdges(edges));
        useEditor.setState(state => ({positions: {...auto, ...state.positions}}));
    }, [nodes, edges, positions]);

    const shownNodes = useMemo(() => nodes.map(node => ({...node, position: positions[node.id] ?? {x: 0, y: 0},
        selected: selection?.kind === 'node' && selection.id === node.id})), [nodes, positions, selection]);
    const shownEdges = useMemo(() => edges.map(edge => ({...edge, selected: selection?.kind === 'edge' && selection.id === edge.id})),
        [edges, selection]);

    const onNodesChange: OnNodesChange<CardNode> = useCallback(changes => {
        for (const change of changes) {
            if (change.type === 'position' && change.position) move(change.id, change.position);
            if (change.type === 'select' && change.selected) select({kind: 'node', id: change.id});
        }
    }, [move, select]);
    const onEdgesChange: OnEdgesChange<Wire> = useCallback(changes => {
        for (const change of changes) if (change.type === 'select' && change.selected) select({kind: 'edge', id: change.id});
    }, [select]);
    const onDelete: OnDelete<CardNode, Wire> = useCallback(({nodes: gone, edges: cut}) => {
        const goneIds = new Set(gone.map(node => node.id));
        // Later list items first, so each index still names its item.
        const wires = cut.filter(edge => edge.data && !goneIds.has(edge.source) && !goneIds.has(edge.target))
            .sort((a, b) => b.data!.index - a.data!.index);
        edit(current => {
            let next = wires.reduce((acc, edge) => edge.data!.output !== undefined ? setOutput(acc, edge.data!.output, undefined)
                : disconnect(acc, edge.data!.target, edge.data!.input, edge.data!.index), current);
            for (const id of goneIds) next = removeNode(next, id);
            return next;
        });
        select(null);
    }, [edit, select]);

    // React Flow has no typed ports; the catalog's port types decide here [@reactFlowValidation].
    const isValidConnection: IsValidConnection<Wire> = useCallback(connection => {
        const {source, sourceHandle, target, targetHandle} = connection;
        if (!sourceHandle || !targetHandle || target === format.frame) return false;
        const given = refType(config, grammar, `${source}.${sourceHandle}`);
        if (target === OUTPUTS_ID) return source !== format.frame && (!given || given === format.output_types[targetHandle]);
        // A wire that closes a same-frame loop becomes @prev, which only boxes and keypoints can be.
        if (given && !format.previous_frame_types.includes(given) && (source === target || wouldCycle(config, source, target))) return false;
        const node = config.nodes.find(item => item.id === target);
        const expected = node && types.get(node.type)?.inputs.find(port => port.name === targetHandle)?.port_types;
        return !expected || !given || expected.includes(given);
    }, [config, grammar, types, format]);

    const onConnect = useCallback(({source, sourceHandle, target, targetHandle}: Connection) => {
        if (!sourceHandle || !targetHandle) return;
        edit(current => {
            if (target === OUTPUTS_ID) return setOutput(current, targetHandle, `${source}.${sourceHandle}`);
            // A wire that would close a same-frame loop can only mean the previous frame's value.
            const prev = source === target || wouldCycle(current, source, target);
            return connect(current, {node: source, port: sourceHandle, prev}, target, targetHandle);
        });
    }, [edit]);

    const onDrop = useCallback((event: DragEvent) => {
        const type = types.get(event.dataTransfer.getData(DRAG_TYPE));
        if (!type) return;
        event.preventDefault();
        event.stopPropagation();
        const id = uniqueId(useEditor.getState().config, type.type, format.reserved_node_ids);
        move(id, flow.screenToFlowPosition({x: event.clientX, y: event.clientY}));
        edit(current => addNode(current, type, id));
        select({kind: 'node', id});
    }, [types, format, flow, edit, move, select]);

    return <div className="pe-canvas pg-canvas" onDragOver={event => event.preventDefault()} onDrop={onDrop}>
        <ReactFlow nodes={shownNodes} edges={shownEdges} nodeTypes={NODE_TYPES} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
            onDelete={onDelete} onConnect={onConnect} isValidConnection={isValidConnection} onPaneClick={() => select(null)}
            deleteKeyCode={['Backspace', 'Delete']} minZoom={0.2} connectionRadius={60} fitView colorMode="dark">
        </ReactFlow>
        <ZoomToolbar/>
    </div>;
}

/** The zoom toolbar of the processing graph, for this canvas. */
function ZoomToolbar() {
    const flow = useReactFlow();
    const {zoom} = useViewport();
    return <div className="pg-zoom" role="toolbar" aria-label="Zoom">
        <button type="button" aria-label="Zoom out" onClick={() => flow.zoomOut()}>−</button>
        <span>{Math.round(zoom * 100)}%</span>
        <button type="button" aria-label="Zoom in" onClick={() => flow.zoomIn()}>+</button>
        <button type="button" onClick={() => flow.fitView()}>Fit all</button>
    </div>;
}

/** The state pill of the Mocap processing window. */
function Status({state = '', title, children}: {state?: string; title?: string; children: ReactNode}) {
    return <span className={clsx('mp-status pe-status', state)} title={title}><i/><span>{children}</span></span>;
}

function CheckStatus({catalog, check, problems}: {catalog: Catalog | null; check: CheckState; problems: Problem[]}) {
    if (!catalog) return <Status>Waiting for the FreeMoCap server…</Status>;
    if (check.status === 'unreachable') return <Status>Tracker check: server not reachable, retrying</Status>;
    if (check.status === 'waiting') return <Status state="running">Checking…</Status>;
    if (problems.length) return <Status state="failed">{problems.length === 1 ? '1 problem' : `${problems.length} problems`} to repair before a save</Status>;
    const warnings = check.result.check?.warnings ?? [];
    return <Status state={warnings.length ? 'caution' : 'complete'}
        title={warnings.map(warning => `${warning.code}: ${warning.message}`).join('\n') || undefined}>
        Ready to save{warnings.length ? ` · ${warnings.length} warning${warnings.length > 1 ? 's' : ''}` : ''}
    </Status>;
}

function Editor() {
    const {catalog, refresh} = useTrackerCatalog();
    const config = useEditor(state => state.config);
    const fileName = useEditor(state => state.fileName);
    const dirty = useEditor(state => state.config !== state.kept);
    const {open, saved, exported, select, edit, move} = useEditor.getState();
    const [message, setMessage] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [question, setQuestion] = useState<Question | null>(null);
    const saving = useRef(false);
    const [history, setHistory] = useState(useEditor.temporal.getState());
    useEffect(() => useEditor.temporal.subscribe(setHistory), []);
    useUndoKeys();
    const fileInput = useRef<HTMLInputElement>(null);
    const flow = useReactFlow();

    const grammar = useMemo(() => ({types: typesByName(catalog?.types ?? []), format: catalog?.format ?? NO_FORMAT}), [catalog]);
    const check = useTrackerCheck(config, refresh);
    const problems = useMemo(() => check.status === 'checked' ? check.result.problems : [], [check]);

    const openNew = useCallback(() => open(structuredClone(grammar.format.new_pipeline) as unknown as PipelineConfig), [open, grammar]);
    // The page opens before the server gives the empty pipeline of the format.
    useEffect(() => {if (catalog && useEditor.getState().config === EMPTY) openNew();}, [catalog, openNew]);
    useEffect(() => {if (dirty) setNotice(null);}, [dirty, config]);
    useEffect(() => {
        if (!dirty) return;
        const ask = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener('beforeunload', ask);
        return () => window.removeEventListener('beforeunload', ask);
    }, [dirty]);

    /** Run `action`, which replaces the pipeline of this window, after a question when it has unsaved work. */
    const replaceWork = (action: () => void) => {
        const {config: current, kept} = useEditor.getState();
        if (current === kept) {action(); return;}
        setQuestion({title: 'Discard changes?', text: `The changes of ${pipelineFileName(current)} are not saved.`, action: 'Discard changes', onYes: action});
    };

    const openText = useCallback((text: string, name: string) => {
        try {
            const {config: opened, hadComments} = parsePipelineYaml(text);
            open(opened, {fileName: name, hadComments});
            setMessage(null);
            requestAnimationFrame(() => flow.fitView());
        } catch (error) {
            setMessage(`Could not open ${name}: ${(error as Error).message}`);
        }
    }, [open, flow]);

    const openFile = async () => {
        if (!picker.showOpenFilePicker) {fileInput.current?.click(); return;}
        try {
            const [handle] = await picker.showOpenFilePicker({types: [YAML_FILE]});
            const file = await handle.getFile();
            openText(await file.text(), file.name);
        } catch (error) {
            if ((error as DOMException).name !== 'AbortError') setMessage((error as Error).message);
        }
    };

    const openFromTracker = async (key: string) => {
        try {
            const {config: opened, ...file} = await openPipeline(key);
            open(opened, file);
            setMessage(null);
            requestAnimationFrame(() => flow.fitView());
        } catch (error) {
            setMessage(`Could not open ${key}: ${(error as Error).message}`);
        }
    };

    const save = async (replaces = useEditor.getState().sha256) => {
        if (saving.current) return; // A double click must not ask to replace the file of its first click.
        saving.current = true;
        const sent = useEditor.getState().config;
        try {
            const result = await savePipeline(sent, replaces);
            if (result.exists) {
                const found = result.exists_sha256;
                setQuestion({title: 'Replace pipeline?', text: `${result.exists} is already in your pipelines, with other content. Replace it with this pipeline?`,
                    action: 'Replace', onYes: () => save(found)});
            } else if (result.problems?.length) {
                const [{message: first}, ...more] = result.problems;
                setMessage(`Not saved. ${first}${more.length ? ` (and ${more.length} more, listed below)` : ''}`);
                return;
            } else {
                saved(sent, result.sha256!);
                setNotice('Saved in your pipelines. You can choose it in the tracking settings.');
                refresh();
            }
            setMessage(null);
        } catch (error) {
            setMessage(`Could not save: ${(error as Error).message}`);
        } finally {
            saving.current = false;
        }
    };

    /** Write a file at a place that the user chooses, also for a pipeline that is not finished. */
    const exportFile = async () => {
        const text = toPipelineYaml(config);
        const name = pipelineFileName(config);
        try {
            if (picker.showSaveFilePicker) {
                const chosen = await picker.showSaveFilePicker({suggestedName: name, types: [YAML_FILE]});
                const writable = await chosen.createWritable();
                await writable.write(text);
                await writable.close();
            } else {
                const link = document.createElement('a');
                link.href = URL.createObjectURL(new Blob([text], {type: 'application/yaml'}));
                link.download = name;
                link.click();
                URL.revokeObjectURL(link.href);
            }
            exported(config);
            setMessage(null);
        } catch (error) {
            if ((error as DOMException).name !== 'AbortError') setMessage(`Could not export: ${(error as Error).message}`);
        }
    };

    const addAtCentre = (type: NodeType) => {
        const id = uniqueId(config, type.type, grammar.format.reserved_node_ids);
        const bounds = document.querySelector('.pe-canvas')?.getBoundingClientRect();
        if (bounds) move(id, flow.screenToFlowPosition({x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2}));
        edit(current => addNode(current, type, id));
        select({kind: 'node', id});
    };

    const onFileDrop = (event: DragEvent) => {
        const file = event.dataTransfer.files[0];
        if (!file) return;
        event.preventDefault();
        file.text().then(text => replaceWork(() => openText(text, file.name)));
    };

    return <div className="pe-app" onDragOver={event => event.preventDefault()} onDrop={onFileDrop}>
        <header className="mp-title">
            <h1>Pipeline editor</h1>
            <span className="mp-recording">{fileName ?? (config.pipeline_id && pipelineFileName(config))}{dirty && ' (not saved)'}</span>
            {config.description && <span className="mp-inventory pe-description" title={config.description}>{config.description}</span>}
        </header>
        <div className="mp-head" role="toolbar" aria-label="Pipeline file">
            <button type="button" className="mp-small-button" disabled={!catalog} onClick={() => replaceWork(() => {openNew(); setMessage(null);})}>New</button>
            <button type="button" className="mp-small-button" onClick={() => replaceWork(openFile)}>Open…</button>
            <select className="mp-small-button" aria-label="Open a Tracker pipeline" value=""
                onChange={event => {const key = event.target.value; if (key) replaceWork(() => openFromTracker(key));}}>
                <option value="">Open from Tracker…</option>
                {catalog?.pipelines.map(offer => <option key={offer.key} value={offer.key}
                    title={[offer.key, offer.problem ?? offer.description].filter(Boolean).join('\n')}>{offer.name}{offer.made_by_user ? ' (yours)' : ''}</option>)}
            </select>
            <button type="button" className="mp-small-button" title="Save in your pipelines, so that you can choose it in the tracking settings"
                onClick={() => save()}>Save</button>
            <button type="button" className="mp-small-button" title="Write a file at a place that you choose, also when the pipeline is not finished"
                onClick={exportFile}>Export…</button>
            <button type="button" className="mp-small-button" disabled={!history.pastStates.length} onClick={() => history.undo()}
                title="Undo (Ctrl+Z)">Undo</button>
            <button type="button" className="mp-small-button" disabled={!history.futureStates.length} onClick={() => history.redo()}
                title="Redo (Ctrl+Shift+Z)">Redo</button>
            <button type="button" className="mp-small-button" title="Lay out every node again"
                onClick={() => {useEditor.setState({positions: {}}); requestAnimationFrame(() => flow.fitView());}}>Tidy layout</button>
            <CheckStatus catalog={catalog} check={check} problems={problems}/>
            <input ref={fileInput} type="file" accept=".yaml,.yml,.json" hidden onChange={event => {
                const file = event.target.files?.[0];
                if (file) file.text().then(text => replaceWork(() => openText(text, file.name)));
                event.target.value = '';
            }}/>
        </div>
        {message && <p className="pe-message" role="alert">{message}</p>}
        {notice && <p className="pe-message done" role="status">{notice}</p>}
        <main className="mp-body">
            <Palette types={catalog?.types ?? []} onAdd={addAtCentre}/>
            <div className="mp-main"><Canvas grammar={grammar} problems={problems} catalogReady={!!catalog}/></div>
            <Inspector grammar={grammar} catalog={catalog}/>
        </main>
        <footer className="pe-problems" aria-label="Problems">
            {problems.length === 0 ? <span className="pe-note">{check.status === 'checked' ? 'No problems found.' : 'Waiting for the check of the FreeMoCap server…'}</span>
                : problems.map((problem, index) => <button key={index} type="button" className="pe-problem"
                    onClick={() => problem.node_id && select({kind: 'node', id: problem.node_id})}>
                    {problem.rule && <code>{problem.rule}</code>} {problem.message}
                </button>)}
        </footer>
        {question && <TrackerSettingsDialog compact title={question.title} onClose={() => setQuestion(null)} footer={<>
            <ButtonSm text="Cancel" onClick={() => setQuestion(null)}/>
            <ButtonSm text={question.action} className="primary accent" textColor="text-white" onClick={() => {setQuestion(null); question.onYes();}}/>
        </>}><p>{question.text}</p></TrackerSettingsDialog>}
    </div>;
}

export default function PipelineEditor() {
    return <ReactFlowProvider><Editor/></ReactFlowProvider>;
}
