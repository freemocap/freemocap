// The pipeline config as plain data, and the edits of the editor.
// Node types, ports and params come only from Tracker's catalog (`/tracker/nodes`) [@comfyuiServerOverview], the names and the
// outputs of the file format from `/tracker/format`, and every problem from `/tracker/pipelines/check`.
import yaml from 'js-yaml';
import type {OperationData} from '@freemocap/client/http';

export type NodeType = OperationData<'tracker_list_node_types'>[number];
/** `Required`: the server always sends each field, but a field with a default is optional in its schema. */
export type PipelineFormat = Required<OperationData<'tracker_get_pipeline_format'>>;
/** One reason why Tracker does not save the config. */
export type Problem = OperationData<'tracker_check_pipeline_config'>['problems'][number];

/** What Tracker says that a config can hold. */
export interface Grammar {types: Map<string, NodeType>; format: PipelineFormat}

/** Until the server answers: a file can open, and only Tracker's answer gives the frame, the outputs and the name rules. */
export const NO_FORMAT: PipelineFormat = {
    frame: '', frame_ports: {}, output_types: {}, previous_frame_types: [], reserved_node_ids: [], name_pattern: '', source_name_pattern: '',
    reserved_source_names: [], version_pattern: '', new_pipeline: {schema_version: '', pipeline_id: '', source: {name: '', version: ''}, nodes: [], outputs: {}},
};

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
    /** The delivered outputs: the keys of the format's `output_types`, one or more. */
    outputs: Record<string, string>;
    instrumentation?: {timing_spans?: string[]; taps?: {action: string; name: string; port: string}[]};
    [key: string]: unknown;
}

export const VARIADIC = '*';
const PORT_REF = /^([a-z][a-z0-9_-]*)\.([a-z][a-z0-9_]*)(@prev)?$/;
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

const matches = (pattern: string, text: string) => new RegExp(pattern).test(text);

/** Why a name of the file cannot be `text`, or null. */
export const nameError = (format: PipelineFormat, text: string) =>
    matches(format.name_pattern, text) ? null : 'lower case, digits, _ and -; starts with a letter';

export const nodeIdError = ({nodes}: PipelineConfig, format: PipelineFormat, text: string) => nameError(format, text)
    ?? (format.reserved_node_ids.includes(text) ? 'this name is reserved' : nodes.some(node => node.id === text) ? 'another node has this id' : null);

export const sourceNameError = (format: PipelineFormat, text: string) => format.reserved_source_names.includes(text)
    ? 'this name is reserved for the built-in pipelines' : matches(format.source_name_pattern, text) ? null : 'lower case, digits and -; for example my-lab';

export const versionError = (format: PipelineFormat, text: string) =>
    matches(format.version_pattern, text) ? null : 'not a version number, for example 0.1.0';

/** The port type a reference gives, or undefined when it is not known. An output with two or more
 *  port types takes the type of its `any_from` inputs that are not `@prev`. */
export function refType(config: PipelineConfig, grammar: Grammar, ref: string, seen = new Set<string>()): string | undefined {
    const parsed = parseRef(ref);
    if (!parsed) return undefined;
    const {types, format} = grammar;
    if (parsed.node === format.frame) return format.frame_ports[parsed.port];
    const node = config.nodes.find(item => item.id === parsed.node);
    const type = node && types.get(node.type);
    const declared = type && portTypes(type.outputs, parsed.port);
    if (!node || !type || !declared || declared.length === 1) return declared?.[0];
    if (seen.has(node.id)) return undefined;
    const given = new Set(inputItems(node)
        .filter(([name, source]) => type.any_from.includes(name) && !source.endsWith('@prev'))
        .map(([, source]) => refType(config, grammar, source, new Set([...seen, node.id]))));
    given.delete(undefined);
    return given.size === 1 ? [...given][0] : undefined;
}

/** The same-frame sources of each node: `@prev` edges do not count. */
const sameFrameEdges = (config: PipelineConfig) => new Map(config.nodes.map(node => [node.id,
    new Set(inputItems(node).map(([, ref]) => parseRef(ref)).filter(ref => ref && !ref.prev).map(ref => ref!.node))]));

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
    reaches(sameFrameEdges(config), source, target);

/** Why a reference cannot change between this frame and the previous one, or null. */
export function prevError(config: PipelineConfig, grammar: Grammar, target: string, ref: string): string | null {
    const parsed = parseRef(ref);
    if (!parsed) return 'not a reference to a port';
    if (parsed.prev) return parsed.node === target || wouldCycle(config, parsed.node, target)
        ? 'Reading this frame would make a loop.' : null;
    const given = refType(config, grammar, ref);
    return !given || grammar.format.previous_frame_types.includes(given) ? null : `A ${given} port has no value of the previous frame.`;
}

// ---------- edits: each returns a new config and leaves the rest of the data as it was ----------

const withNodes = (config: PipelineConfig, nodes: PipelineNode[]): PipelineConfig => ({...config, nodes});
const mapNode = (config: PipelineConfig, id: string, change: (node: PipelineNode) => PipelineNode) =>
    withNodes(config, config.nodes.map(node => node.id === id ? change(node) : node));

export function uniqueId(config: PipelineConfig, base: string, reserved: string[] = []): string {
    const stem = base.replace(/[^a-z0-9_-]/g, '_');
    const taken = new Set([...config.nodes.map(node => node.id), ...reserved]);
    if (!taken.has(stem)) return stem;
    let index = 2;
    while (taken.has(`${stem}_${index}`)) index++;
    return `${stem}_${index}`;
}

export function addNode(config: PipelineConfig, type: NodeType, id: string): PipelineConfig {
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

/** Set the model of a node. The values that belong to the old model go, because the new model can refuse them. */
export function setModel(config: PipelineConfig, id: string, type: NodeType, value: unknown): PipelineConfig {
    const cleared = (type.model_dependent_params ?? []).reduce((next, name) => setParam(next, id, name, undefined), config);
    return setParam(cleared, id, type.model_param!, value);
}

/** The JSON Schema of a param, as far as the editor reads it. */
export interface ParamSchema {
    type?: string;
    const?: unknown;
    enum?: unknown[];
    minimum?: number;
    maximum?: number;
    exclusiveMinimum?: number;
    exclusiveMaximum?: number;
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

/** The number that a field may take for `text`: the nearest one in the range of the schema, or undefined when there is none. */
export function numberFor(schema: ParamSchema, text: string): number | undefined {
    const typed = Number(text);
    if (!text.trim() || !Number.isFinite(typed)) return undefined;
    const value = Math.min(Math.max(schema.type === 'integer' ? Math.round(typed) : typed, schema.minimum ?? -Infinity), schema.maximum ?? Infinity);
    return value > (schema.exclusiveMinimum ?? -Infinity) && value < (schema.exclusiveMaximum ?? Infinity) ? value : undefined;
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
