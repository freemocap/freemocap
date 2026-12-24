// The right panel: the selected node's id, inputs and params, the selected wire, or the pipeline itself.
import {useEffect, useState} from 'react';
import SettingRow from '@/components/common/settings-layout/setting-row';
import SettingToggleSwitch from '@/components/common/settings-layout/setting-toggle-switch';
import SettingsGroupHeading from '@/components/common/settings-layout/settings-group-heading';
import {useEditor} from './editor-store';
import {OUTPUTS_ID} from './flow-graph';
import ParamField from './ParamField';
import {
    disconnect, type Grammar, inputItems, nameError, type NodeType, nodeIdError, paramRows, type PipelineConfig, prevError, removeNode, renameNode, setModel,
    setNodeDescription, setOutput, setParam, setPrev, sourceNameError, versionError, withText,
} from './pipeline-model';
import type {Catalog} from './tracker-service';

/** A text field that commits on blur or Enter, and only when `valid` accepts the text. `multiline` commits on blur only. */
function CommitInput({label, value, valid = () => null, onCommit, multiline = false}: {label: string; value: string;
    valid?: (text: string) => string | null; onCommit: (text: string) => void; multiline?: boolean}) {
    const [text, setText] = useState(value);
    useEffect(() => setText(value), [value]);
    const error = text === value ? null : valid(text);
    const commit = () => {if (text !== value && !error) onCommit(text); else setText(value);};
    const props = {'aria-label': label, className: 'setting-text-input', value: text, onBlur: commit};
    return <span className="pe-json-input">
        {multiline ? <textarea {...props} rows={Math.min(6, Math.max(2, text.split('\n').length))} onChange={event => setText(event.target.value)}
            onKeyDown={event => {if (event.key === 'Escape') setText(value);}}/>
            : <input {...props} onChange={event => setText(event.target.value)}
                onKeyDown={event => {if (event.key === 'Enter') commit(); if (event.key === 'Escape') setText(value);}}/>}
        {error && <span className="pe-field-error">{error}</span>}
    </span>;
}

function NodeInspector({config, id, type, grammar, catalog}: {config: PipelineConfig; id: string; type: NodeType | undefined; grammar: Grammar;
    catalog: Catalog | null}) {
    const edit = useEditor(state => state.edit);
    const select = useEditor(state => state.select);
    const node = config.nodes.find(item => item.id === id)!;
    const models = catalog?.models ?? [];
    const model = models.find(item => item.key === node.params?.[type?.model_param ?? '']);
    const choicesFor = (param: string) => {
        if (param === type?.model_param) return models.map(({key, name}) => ({label: name && name !== key ? `${name} (${key})` : key, value: key}));
        return param === type?.model_size_param && model ? model.sizes.map(size => ({label: size, value: size})) : undefined;
    };
    return <>
        <SettingsGroupHeading text={node.type} info={{title: node.type, text: type ? `Tracker section ${type.section}.`
            : 'The catalog has no node type of this name. The node keeps its data, and Tracker refuses the file until it is replaced.'}}/>
        <SettingRow label="id" info={{title: 'Node id', text: 'Renaming updates every reference to this node.'}}
            control={<CommitInput label="node id" value={id}
                valid={text => nodeIdError(config, grammar.format, text)}
                onCommit={text => {edit(current => renameNode(current, id, text)); select({kind: 'node', id: text});}}/>}/>
        <SettingRow label="description" info={{title: 'Node description', text: 'Shown as the hover tip of the card. Empty removes it.'}}
            control={<CommitInput label="node description" value={node.description ?? ''} multiline
                onCommit={text => edit(current => setNodeDescription(current, id, text))}/>}/>
        {inputItems(node).map(([input, ref], index) => ({input, ref, index, locked: prevError(config, grammar, id, ref)})).map(({input, ref, index, locked}) => <SettingRow key={`${input}${index}`} label={`${input} ← ${ref.replace(/@prev$/, '')}`}
            info={{title: input, text: 'Read from the previous frame (@prev) to feed a value back; such edges do not count as cycles.' + (locked ? ` ${locked}` : '')}}
            control={<span className="pe-param-control">
                <SettingToggleSwitch label={`${input} from the previous frame`} isToggled={ref.endsWith('@prev')} disabled={locked !== null}
                    onToggle={prev => edit(current => setPrev(current, id, input, index, prev))}/>
                <button type="button" className="pe-reset" aria-label={`Disconnect ${input}`} title="Disconnect"
                    onClick={() => edit(current => disconnect(current, id, input, index))}>×</button>
            </span>}/>)}
        {type && paramRows(type, node).map(({param, schema, value, target, next}) => <ParamField key={param.name} param={param} schema={schema} value={value}
            choices={choicesFor(param.name)}
            onChange={changed => edit(current => param.name === type.model_param ? setModel(current, id, type, changed) : setParam(current, id, target, next(changed)))}/>)}
        <button type="button" className="mp-small-button btn-danger pe-danger" onClick={() => {edit(current => removeNode(current, id)); select(null);}}>
            Delete node
        </button>
    </>;
}

function PipelineInspector({config, grammar: {format}}: {config: PipelineConfig; grammar: Grammar}) {
    const edit = useEditor(state => state.edit);
    const hadComments = useEditor(state => state.hadComments);
    const field = (label: string, value: string, set: (current: PipelineConfig, text: string) => PipelineConfig, valid?: (text: string) => string | null,
        multiline = false) =>
        <SettingRow label={label} info={{title: label, text: `The ${label} of the pipeline file.`}}
            control={<CommitInput label={label} value={value} valid={valid} multiline={multiline} onCommit={text => edit(current => set(current, text))}/>}/>;
    return <>
        <SettingsGroupHeading text="Pipeline" info={{title: 'Pipeline', text: 'Select a node or a wire to edit it.'}}/>
        {hadComments && <p className="pe-note">This file has comments. Saving writes Tracker's form of the config, without them.</p>}
        {field('pipeline_id', config.pipeline_id, (current, text) => ({...current, pipeline_id: text}), text => nameError(format, text))}
        {field('name', config.name ?? '', (current, text) => withText(current, 'name', text))}
        {field('description', config.description ?? '', (current, text) => withText(current, 'description', text), undefined, true)}
        {field('source name', config.source.name, (current, text) => ({...current, source: {...current.source, name: text}}), text => sourceNameError(format, text))}
        {field('source version', config.source.version, (current, text) => ({...current, source: {...current.source, version: text}}), text => versionError(format, text))}
        <SettingsGroupHeading text="Outputs" info={{title: 'Outputs', text: `What the pipeline delivers. ${Object.entries(format.output_types).map(([name, type]) => `${name} takes a ${type} port.`).join(' ')} Wire a port into the outputs card to set one. A pipeline needs one or more.`}}/>
        {Object.entries(config.outputs).map(([name, ref]) => <SettingRow key={name} label={`${name} ← ${ref}`}
            info={{title: name, text: 'A delivered output of the pipeline result.'}}
            control={<span className="pe-param-control">
                <button type="button" className="pe-reset" aria-label={`Remove output ${name}`}
                    onClick={() => edit(current => setOutput(current, name, undefined))}>×</button>
            </span>}/>)}
    </>;
}

export default function Inspector({grammar, catalog}: {grammar: Grammar; catalog: Catalog | null}) {
    const config = useEditor(state => state.config);
    const selection = useEditor(state => state.selection);
    const edit = useEditor(state => state.edit);
    let body;
    if (selection?.kind === 'node' && config.nodes.some(node => node.id === selection.id)) {
        const node = config.nodes.find(item => item.id === selection.id)!;
        body = <NodeInspector config={config} id={node.id} type={grammar.types.get(node.type)} grammar={grammar} catalog={catalog}/>;
    } else if (selection?.kind === 'node' && selection.id === grammar.format.frame) {
        body = <p className="pe-note">The camera frame of each call. Its ports: {Object.keys(grammar.format.frame_ports).map(name => <code key={name}>{grammar.format.frame}.{name}</code>)}.</p>;
    } else if (selection?.kind === 'edge') {
        const [target, input, index] = selection.id.split('|');
        body = target === OUTPUTS_ID ? <PipelineInspector config={config} grammar={grammar}/> : <>
            <SettingsGroupHeading text={`${target}.${input}`} info={{title: 'Wire', text: 'A reference from an output port to an input.'}}/>
            <button type="button" className="mp-small-button btn-danger pe-danger" onClick={() => edit(current => disconnect(current, target, input, Number(index)))}>
                Disconnect
            </button>
        </>;
    } else {
        body = <PipelineInspector config={config} grammar={grammar}/>;
    }
    return <aside className="pe-inspector pg-node-settings settings-layout">{body}</aside>;
}
