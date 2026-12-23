// The pipeline config as plain data, the general graph checks and the edits of the editor.
// Node types, ports and params come only from Tracker's catalog (`/tracker/nodes`) [@comfyuiServerOverview]; the rules that
// belong to one node type run in Tracker, through `/tracker/pipelines/check`.
import yaml from 'js-yaml';
import type {OperationData} from '@freemocap/client/http';

export type NodeType = OperationData<'tracker_list_node_types'>[number];

/** One node as Tracker writes it. Keys the editor does not know pass through unchanged. */
export interface PipelineNode {
    id: string;
    type: string;
    inputs?: Record<string, string> | string[];
    params?: Record<string, unknown>;
    description?: string;
    [key: string]: unknown;
}

export interface PipelineConfig {
    schema_version: string;
    pipeline_id: string;
    /** The name for people, on one line. */
    name?: string;
    source: {name: string; version: string};
    description?: string;
    nodes: PipelineNode[];
    /** The delivered outputs: the keys of `OUTPUT_TYPES`, one or more. */
    outputs: Record<string, string>;
    instrumentation?: {timing_spans?: string[]; taps?: {action: string; name: string; port: string}[]};
    [key: string]: unknown;
}

export interface Problem {
    /** Tracker's rule ID, for example `V-pipeline.graph-3`; null for a node type the catalog lacks or a Tracker refusal without one. */
    rule: string | null;
    nodeId?: string;
    message: string;
    /** Tracker's whole refusal, on a problem that came from Tracker's check rather than the TS checks. */
    tracker?: string;
}

// The file grammar of skellytracker/core/pipelines/config.py; fixtures/broken.json catches drift.
export const FRAME = 'frame';
export const FRAME_PORT = 'image';
export const VARIADIC = '*';
const RESERVED_IDS = ['pipeline', FRAME];
/** The keys of the `outputs` block and the port type each takes. */
export const OUTPUT_TYPES: Record<string, string> = {wholebody: 'keypoints', holistic: 'keypoints', hands: 'keypoints', boxes: 'boxes'};
/** The port types an `@prev` reference can name. */
export const PREV_TYPES = ['boxes', 'keypoints'];
const PORT_REF = /^([a-z][a-z0-9_-]*)\.([a-z][a-z0-9_]*)(@prev)?$/;
export const NAME = /^[a-z][a-z0-9_-]*$/;
/** shortcut: a copy of the version of Tracker's built-in pipelines, which a test compares; read it from Tracker when the catalog gives it. */
const SCHEMA_VERSION = '2.0.0-alpha.2';

export interface PortRef {node: string; port: string; prev: boolean}

export const parseRef = (ref: string): PortRef | null => {
    const match = PORT_REF.exec(ref);
    return match ? {node: match[1], port: match[2], prev: match[3] !== undefined} : null;
};

export const formatRef = ({node, port, prev}: PortRef) => `${node}.${port}${prev ? '@prev' : ''}`;

/** (input name, reference) of each input; each item of a variadic list has the name `*`. */
export const inputItems = (node: PipelineNode): [string, string][] =>
    Array.isArray(node.inputs) ? node.inputs.map(ref => [VARIADIC, ref]) : Object.entries(node.inputs ?? {});

export const isVariadic = (type: NodeType) => type.inputs.some(port => port.name === VARIADIC);

export const typesByName = (types: NodeType[]) => new Map(types.map(type => [type.type, type]));

const portTypes = (ports: NodeType['inputs'], name: string) => ports.find(port => port.name === name)?.port_types;

/** The port type a reference gives, or undefined when it is not known. An output with two or more
 *  port types takes the type of its `any_from` inputs that are not `@prev`. */
export function refType(config: PipelineConfig, types: Map<string, NodeType>, ref: string, seen = new Set<string>()): string | undefined {
    const parsed = parseRef(ref);
    if (!parsed) return undefined;
    if (parsed.node === FRAME) return parsed.port === FRAME_PORT ? 'image' : undefined;
    const node = config.nodes.find(item => item.id === parsed.node);
    const type = node && types.get(node.type);
    const declared = type && portTypes(type.outputs, parsed.port);
    if (!node || !type || !declared || declared.length === 1) return declared?.[0];
    if (seen.has(node.id)) return undefined;
    const given = new Set(inputItems(node)
        .filter(([name, source]) => type.any_from.includes(name) && !source.endsWith('@prev'))
        .map(([, source]) => refType(config, types, source, new Set([...seen, node.id]))));
    given.delete(undefined);
    return given.size === 1 ? [...given][0] : undefined;
}

/** The same-frame sources of each node: `@prev` edges and the frame do not count. */
const sameFrameEdges = (config: PipelineConfig) => new Map(config.nodes.map(node => [node.id,
    new Set(inputItems(node).map(([, ref]) => parseRef(ref)).filter(ref => ref && !ref.prev && ref.node !== FRAME).map(ref => ref!.node))]));

/** True when `from` reaches `to` over same-frame edges, walking from each node to its sources. */
function reaches(edges: Map<string, Set<string>>, from: string, to: string): boolean {
    const stack = [from];
    const seen = new Set<string>();
    while (stack.length) {
        const id = stack.pop()!;
        if (id === to) return true;
        if (seen.has(id)) continue;
        seen.add(id);
        stack.push(...(edges.get(id) ?? []));
    }
    return false;
}

/** True when a same-frame edge from `source` into `target` would make a cycle. */
export const wouldCycle = (config: PipelineConfig, source: string, target: string) =>
    source !== FRAME && reaches(sameFrameEdges(config), source, target);

/** The line of Tracker's refusal that names a rule, else its first field error, for a one-line status. */
export function refusalLine(error: string): string {
    const lines = error.split('\n').map(line => line.replace(/^\s*Value error, /, '').replace(/\s*\[type=.*$/, '').trimEnd());
    const rule = lines.map(line => line.trim()).find(line => line.startsWith('V-'));
    if (rule) return rule;
    // pydantic: a count header, then each error's unindented `loc` and its indented message on the next line
    const at = lines.findIndex((line, index) => index > 0 && /^\S/.test(line) && /^\s+\S/.test(lines[index + 1] ?? ''));
    return at > 0 ? `${lines[at]}: ${lines[at + 1].trim()}` : lines[0];
}

/** Every general graph problem, not only the first one Tracker raises. */
export function checkGraph(config: PipelineConfig, types: Map<string, NodeType>): Problem[] {
    const problems: Problem[] = [];
    const add = (rule: string | null, message: string, nodeId?: string) => problems.push({rule, message, nodeId});
    const ids = new Set<string>();
    for (const node of config.nodes) {
        if (RESERVED_IDS.includes(node.id)) add('V-pipeline.graph-1', `the node id ${node.id} is reserved`, node.id);
        else if (ids.has(node.id)) add('V-pipeline.graph-1', `the node id ${node.id} is not unique`, node.id);
        ids.add(node.id);
        if (!types.has(node.type)) add(null, `${node.id}: the catalog has no node type ${node.type}`, node.id);
    }
    const nodeById = new Map(config.nodes.map(node => [node.id, node]));
    const sourceProblem = (ref: string, output: boolean): string | null => {
        const parsed = parseRef(ref);
        if (!parsed) return `${ref} is not <node>.<port> with an optional @prev`;
        if (output && (parsed.prev || parsed.node === FRAME)) return `${ref}: an output must not be @prev or the frame`;
        if (parsed.node === FRAME) return parsed.port === FRAME_PORT && !parsed.prev ? null : `${ref}: the frame has only the port image`;
        const source = nodeById.get(parsed.node);
        if (!source) return `${ref} names no node`;
        const type = types.get(source.type);
        return !type || portTypes(type.outputs, parsed.port) ? null : `${ref} names no output port of a ${source.type} node`;
    };
    for (const node of config.nodes) {
        const type = types.get(node.type);
        if (!type) continue;
        for (const [name, ref] of inputItems(node)) {
            if (!portTypes(type.inputs, name)) add('V-pipeline.graph-5', `${node.id}: a ${node.type} node has no input ${name}`, node.id);
            const problem = sourceProblem(ref, false);
            if (problem) add('V-pipeline.graph-2', `${node.id}: ${problem}`, node.id);
        }
        const given = inputItems(node).map(([name]) => name);
        for (const port of type.inputs) {
            if (port.required && !given.includes(port.name)) add('V-pipeline.graph-6', `${node.id}: missing input ${port.name}`, node.id);
        }
    }
    const edges = sameFrameEdges(config);
    for (const node of config.nodes) {
        for (const source of edges.get(node.id) ?? []) {
            if (nodeById.has(source) && reaches(edges, source, node.id)) {
                add('V-pipeline.graph-4', `${node.id}: the same-frame edges make a cycle through ${source}`, node.id);
                break;
            }
        }
    }
    for (const node of config.nodes) {
        const type = types.get(node.type);
        if (!type) continue;
        for (const [name, ref] of inputItems(node)) {
            const expected = portTypes(type.inputs, name);
            if (!expected || sourceProblem(ref, false)) continue;
            const given = refType(config, types, ref);
            if (!given) continue;
            if (ref.endsWith('@prev') && !PREV_TYPES.includes(given)) {
                add('V-pipeline.graph-12', `${node.id}.${name}: ${ref} has the type ${given}; @prev names only a boxes or a keypoints port`, node.id);
            } else if (!expected.includes(given)) {
                add('V-pipeline.graph-3', `${node.id}.${name} takes ${expected.join(' or ')}, but ${ref} gives ${given}`, node.id);
            }
        }
        const typing = inputItems(node).filter(([name]) => type.any_from.includes(name));
        if (typing.length && typing.every(([, ref]) => ref.endsWith('@prev'))) {
            add('V-pipeline.graph-9', `${node.id}: each input that gives the output its type is @prev`, node.id);
        }
    }
    for (const [name, ref] of Object.entries(config.outputs)) {
        const expected = Object.hasOwn(OUTPUT_TYPES, name) ? OUTPUT_TYPES[name] : undefined;
        if (!expected) add('V-pipeline.outputs-1', `the output key ${name} is not one of ${Object.keys(OUTPUT_TYPES).join(', ')}`);
        const problem = sourceProblem(ref, true);
        const given = problem ? undefined : refType(config, types, ref);
        if (problem) add('V-pipeline.outputs-1', `output ${name}: ${problem}`, parseRef(ref)?.node);
        else if (expected && given && given !== expected) {
            add('V-pipeline.outputs-4', `the output ${name} must name a ${expected} port, but ${ref} gives ${given}`, parseRef(ref)?.node);
        }
    }
    return problems;
}

// ---------- edits: each returns a new config and leaves the rest of the data as it was ----------

const withNodes = (config: PipelineConfig, nodes: PipelineNode[]): PipelineConfig => ({...config, nodes});
const mapNode = (config: PipelineConfig, id: string, change: (node: PipelineNode) => PipelineNode) =>
    withNodes(config, config.nodes.map(node => node.id === id ? change(node) : node));

export const newPipeline = (): PipelineConfig =>
    ({schema_version: SCHEMA_VERSION, pipeline_id: 'new-pipeline', source: {name: 'user', version: '0.1.0'}, nodes: [], outputs: {}});

export function uniqueId(config: PipelineConfig, base: string): string {
    const stem = base.replace(/[^a-z0-9_-]/g, '_');
    const taken = new Set([...config.nodes.map(node => node.id), ...RESERVED_IDS]);
    if (!taken.has(stem)) return stem;
    let index = 2;
    while (taken.has(`${stem}_${index}`)) index++;
    return `${stem}_${index}`;
}

export function addNode(config: PipelineConfig, type: NodeType, id = uniqueId(config, type.type)): PipelineConfig {
    return withNodes(config, [...config.nodes, {id, type: type.type, inputs: isVariadic(type) ? [] : {}}]);
}

const pointsAt = (ref: string, id: string) => parseRef(ref)?.node === id;

/** Remove a node and every reference to it: its edges and the outputs it gives. */
export function removeNode(config: PipelineConfig, id: string): PipelineConfig {
    const nodes = config.nodes.filter(node => node.id !== id).map(node => {
        if (!inputItems(node).some(([, ref]) => pointsAt(ref, id))) return node;
        const inputs = Array.isArray(node.inputs) ? node.inputs.filter(ref => !pointsAt(ref, id))
            : Object.fromEntries(Object.entries(node.inputs ?? {}).filter(([, ref]) => !pointsAt(ref, id)));
        return {...node, inputs};
    });
    const outputs = Object.fromEntries(Object.entries(config.outputs).filter(([, ref]) => !pointsAt(ref, id)));
    return {...config, nodes, outputs};
}

/** Rename a node and each reference to it: inputs, outputs, taps and timing spans. */
export function renameNode(config: PipelineConfig, from: string, to: string): PipelineConfig {
    const move = (ref: string) => {
        const parsed = parseRef(ref);
        return parsed?.node === from ? formatRef({...parsed, node: to}) : ref;
    };
    const nodes = config.nodes.map(node => ({
        ...node,
        id: node.id === from ? to : node.id,
        ...(node.inputs ? {inputs: Array.isArray(node.inputs) ? node.inputs.map(move)
            : Object.fromEntries(Object.entries(node.inputs).map(([name, ref]) => [name, move(ref)]))} : {}),
    }));
    const outputs = Object.fromEntries(Object.entries(config.outputs).map(([name, ref]) => [name, move(ref)]));
    const instrumentation = config.instrumentation && {
        ...config.instrumentation,
        ...(config.instrumentation.timing_spans ? {timing_spans: config.instrumentation.timing_spans
            .map(span => span.startsWith(`${from}.`) ? `${to}${span.slice(from.length)}` : span)} : {}),
        ...(config.instrumentation.taps ? {taps: config.instrumentation.taps.map(tap => ({...tap, port: move(tap.port)}))} : {}),
    };
    return {...config, nodes, outputs, ...(instrumentation ? {instrumentation} : {})};
}

/** Connect a source port to an input. A variadic input appends; another input replaces its reference. */
export function connect(config: PipelineConfig, source: PortRef, target: string, input: string): PipelineConfig {
    const ref = formatRef(source);
    return mapNode(config, target, node => ({...node, inputs: Array.isArray(node.inputs) ? [...node.inputs, ref]
        : {...node.inputs, [input]: ref}}));
}

/** Remove one input reference; `index` picks the item of a variadic list. */
export function disconnect(config: PipelineConfig, target: string, input: string, index = 0): PipelineConfig {
    return mapNode(config, target, node => ({...node, inputs: Array.isArray(node.inputs) ? node.inputs.filter((_, i) => i !== index)
        : Object.fromEntries(Object.entries(node.inputs ?? {}).filter(([name]) => name !== input))}));
}

/** Read an input reference from the previous frame, or from this frame. */
export function setPrev(config: PipelineConfig, target: string, input: string, index: number, prev: boolean): PipelineConfig {
    const change = (ref: string) => {
        const parsed = parseRef(ref);
        return parsed ? formatRef({...parsed, prev}) : ref;
    };
    return mapNode(config, target, node => ({...node, inputs: Array.isArray(node.inputs) ? node.inputs.map((ref, i) => i === index ? change(ref) : ref)
        : Object.fromEntries(Object.entries(node.inputs ?? {}).map(([name, ref]) => [name, name === input ? change(ref) : ref]))}));
}

/** Set a param; `undefined` removes it, so Tracker's default applies. */
export function setParam(config: PipelineConfig, id: string, name: string, value: unknown): PipelineConfig {
    return mapNode(config, id, node => {
        const params = {...node.params};
        if (value === undefined) delete params[name]; else params[name] = value;
        return {...node, params};
    });
}

/** The JSON Schema of a param, as far as the editor reads it. */
export interface ParamSchema {
    type?: string;
    const?: unknown;
    enum?: unknown[];
    anyOf?: ParamSchema[];
    oneOf?: ParamSchema[];
    $ref?: string;
    properties?: Record<string, ParamSchema>;
}

export interface ParamRow {
    param: NodeType['params'][number];
    schema: ParamSchema | undefined;
    value: unknown;
    /** The top-level param this row changes, and its value after the row gets `value`. */
    target: string;
    next: (value: unknown) => unknown;
}

/** One row for each param of a node. A param group, for example `filter`, gives no row of its own: its fields
 *  follow it in the catalog as `filter.<field>`. Of these, only the fields of the group's current form get a row. */
// shortcut: one level of groups; walk the whole path when Tracker nests a group in a group.
export function paramRows(type: NodeType, node: PipelineNode): ParamRow[] {
    const {properties = {}, $defs = {}} = type.params_schema as {properties?: Record<string, ParamSchema>; $defs?: Record<string, ParamSchema>};
    const forms = (name: string) => (properties[name]?.oneOf ?? [properties[name] ?? {}])
        .map(form => form.$ref ? $defs[form.$ref.split('/').pop()!] ?? {} : form).filter(form => form.properties).map(form => form.properties!);
    return type.params.flatMap((param): ParamRow[] => {
        const [group, field] = param.name.split('.');
        const all = forms(group);
        if (!field) return all.length ? [] : [{param, schema: properties[group], value: node.params?.[group], target: group, next: value => value}];
        // The field that names the form is the constant one, for example `method`.
        const tag = Object.keys(all[0] ?? {}).find(name => all[0][name].const !== undefined);
        const fallback = type.params.find(item => item.name === group)?.default as Record<string, unknown> | null | undefined;
        const given = node.params?.[group];
        const current = given && typeof given === 'object' ? given as Record<string, unknown> : undefined;
        if (field === tag) return [{param: {...param, required: false, default: fallback?.[tag] ?? null},
            schema: {enum: all.map(form => form[tag].const)}, value: current ? current[tag] : given, target: group,
            // Another form has other fields, so a new choice starts from its defaults.
            next: value => value === undefined ? undefined : {[tag]: value}}];
        const chosen = tag && (current ?? fallback)?.[tag];
        const form = tag ? all.find(item => item[tag].const === chosen) : all[0];
        if (!form?.[field]) return [];
        return [{param, schema: form[field], value: current?.[field], target: group, next: value => {
            const {[field]: _, ...rest} = {...(tag ? {[tag]: chosen} : {}), ...current};
            return value === undefined ? rest : {...rest, [field]: value};
        }}];
    });
}

/** Set the name or the description of a pipeline or a node. Empty text removes the key, so a file that had none stays without one. */
export function withText<T extends object>(item: T, key: 'name' | 'description', text: string): T {
    const {[key]: _, ...rest} = item as T & Record<string, unknown>;
    return text ? {...item, [key]: text} : rest as T;
}

export const setNodeDescription = (config: PipelineConfig, id: string, text: string) =>
    mapNode(config, id, node => withText(node, 'description', text));

/** Set an output; `undefined` removes it. */
export function setOutput(config: PipelineConfig, name: string, ref: string | undefined): PipelineConfig {
    const outputs = {...config.outputs};
    if (ref === undefined) delete outputs[name]; else outputs[name] = ref;
    return {...config, outputs};
}

// ---------- files ----------

export interface ParsedFile {config: PipelineConfig; hadComments: boolean}

export function parsePipelineYaml(text: string): ParsedFile {
    const config = yaml.load(text) as PipelineConfig;
    if (!config || typeof config !== 'object' || !Array.isArray(config.nodes)) throw new Error('not a pipeline config: it has no nodes list');
    // shortcut: a `#` after a space can also sit inside a quoted string; the warning is then a false alarm.
    return {config, hadComments: /(^|\s)#/m.test(text)};
}

export const toPipelineYaml = (config: PipelineConfig) =>
    yaml.dump(config, {noRefs: true, lineWidth: -1, sortKeys: false});

export const pipelineFileName = (config: PipelineConfig) => `${config.pipeline_id}.pipeline.yaml`;
