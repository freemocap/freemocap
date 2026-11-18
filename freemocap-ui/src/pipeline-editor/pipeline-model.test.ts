// Run: npm test (tools/test-sdk-integration.mjs bundles every *.test.ts under src).
// Fixtures come from skellytracker: python freemocap-ui/tools/make-pipeline-editor-fixtures.py (see its docstring).
import assert from 'node:assert/strict';
import {test} from 'node:test';
import yaml from 'js-yaml';
import {
    addNode, checkGraph, connect, disconnect, type NodeType, parsePipelineYaml, type PipelineConfig, refType, refusalLine, removeNode,
    renameNode, setNodeDescription, setParam, setPrev, toPipelineYaml, typesByName, wouldCycle,
} from './pipeline-model';
import nodeTypes from './fixtures/node-types.json';
import examples from './fixtures/examples.json';
import broken from './fixtures/broken.json';

const types = typesByName(nodeTypes as NodeType[]);
const exported = Object.values(examples).filter(example => example.export).map(example => example.export as unknown as PipelineConfig);
const builtIn = (examples as Record<string, {export: unknown}>)['pipelines/yolox-rtmw-wholebody.pipeline.yaml'].export as PipelineConfig;
const rules = (config: PipelineConfig) => checkGraph(config, types).map(problem => problem.rule);

test('every example file survives open and save unchanged', () => {
    for (const [name, example] of Object.entries(examples)) {
        const {config} = parsePipelineYaml(example.yaml);
        assert.deepEqual(yaml.load(toPipelineYaml(config)), yaml.load(example.yaml), name);
    }
});

test("saving Tracker's minimal export writes exactly that export", () => {
    assert.ok(exported.length >= 2);
    for (const config of exported) assert.deepEqual(parsePipelineYaml(toPipelineYaml(config)).config, config, config.pipeline_id);
});

test('every example passes the general graph checks', () => {
    for (const [name, example] of Object.entries(examples)) assert.deepEqual(rules(parsePipelineYaml(example.yaml).config), [], name);
});

test("each broken variant gets the rule ID Tracker's load raises", () => {
    for (const [name, variant] of Object.entries(broken)) {
        assert.ok(rules(variant.config as unknown as PipelineConfig).includes(variant.rule), `${name}: expected ${variant.rule}`);
    }
});

test('an output with two or more port types takes the type of its non-@prev any_from inputs', () => {
    assert.equal(refType(builtIn, types, 'box.value'), 'boxes');
    assert.equal(refType(builtIn, types, 'trigger.redetect'), 'flag');
    assert.equal(refType(addNode(builtIn, types.get('gate')!, 'loose'), types, 'loose.value'), undefined);
    assert.equal(refType(builtIn, types, 'carried_box.value'), 'boxes');
    assert.equal(refType(builtIn, types, 'frame.image'), 'image');
});

test("a one-line refusal is Tracker's rule line, else pydantic's first field error", () => {
    // Recorded from skellytracker's load_pipeline on the built-in with two bad fields.
    const fields = "2 validation errors for PipelineConfig\nnodes.6.smooth_boxes.colour\n  Extra inputs are not permitted [type=extra_forbidden, input_value='red', input_type=str]\n    For further information visit https://errors.pydantic.dev/2.14/v/extra_forbidden\nnodes.7.onnx_model.params.size\n  Input should be a valid string [type=string_type, input_value=7, input_type=int]";
    assert.equal(refusalLine(fields), 'nodes.6.smooth_boxes.colour: Extra inputs are not permitted');
    assert.equal(refusalLine('1 validation error for PipelineConfig\n  Value error, V-node.gate-1: carried_box: bad [type=value_error]'), 'V-node.gate-1: carried_box: bad');
    assert.equal(refusalLine('no such pipeline'), 'no such pipeline');
});

test('a same-frame edge back into a source is a cycle; the frame never is', () => {
    assert.equal(wouldCycle(builtIn, 'crop', 'box'), true);
    assert.equal(wouldCycle(builtIn, 'wholebody', 'crop'), true);
    assert.equal(wouldCycle(builtIn, 'box', 'wholebody'), false);
    assert.equal(wouldCycle(builtIn, 'frame', 'trigger'), false);
});

test('removing a node removes the references and outputs that named it', () => {
    const config = removeNode(builtIn, 'wholebody');
    assert.equal(config.nodes.some(node => node.id === 'wholebody'), false);
    assert.equal(JSON.stringify(config).includes('wholebody.'), false);
    assert.ok(rules(config).every(rule => rule !== 'V-pipeline.graph-2'));
});

test('renaming a node follows every reference, including @prev ones', () => {
    const config = renameNode(builtIn, 'crop', 'box_filter');
    assert.equal(JSON.stringify(config).includes('"crop.'), false);
    assert.ok(JSON.stringify(config).includes('box_filter.boxes@prev'));
    assert.deepEqual(rules(config), []);
});

test('a node description is set, survives a rename, and empty text removes the key', () => {
    const text = 'Crops\nthe person.';
    let config = setNodeDescription(builtIn, 'crop', text);
    assert.equal(config.nodes.find(node => node.id === 'crop')!.description, text);
    config = renameNode(config, 'crop', 'cut');
    assert.equal(config.nodes.find(node => node.id === 'cut')!.description, text);
    config = setNodeDescription(config, 'cut', '');
    assert.equal('description' in config.nodes.find(node => node.id === 'cut')!, false);
    const bare = setNodeDescription(builtIn, 'crop', '');
    assert.deepEqual(setNodeDescription(bare, 'crop', ''), bare);
});

test('building a pipeline from nothing gives a config the checks accept', () => {
    const empty: PipelineConfig = {schema_version: '2.0.0', pipeline_id: 'built', source: {name: 'user', version: '0.1.0'}, nodes: [], outputs: {}};
    let config = addNode(empty, types.get('smooth_boxes')!);
    config = addNode(config, types.get('first_of')!);
    assert.deepEqual(config.nodes.map(node => node.id), ['smooth_boxes', 'first_of']);
    assert.deepEqual(rules(config).sort(), ['V-pipeline.graph-6', 'V-pipeline.graph-6']);
    config = connect(config, {node: 'smooth_boxes', port: 'boxes', prev: true}, 'first_of', '*');
    assert.deepEqual(rules(config).sort(), ['V-pipeline.graph-6', 'V-pipeline.graph-9']);
    config = connect(config, {node: 'first_of', port: 'value', prev: false}, 'smooth_boxes', 'boxes');
    assert.deepEqual(rules(config), ['V-pipeline.graph-9']);
    config = setPrev(config, 'first_of', '*', 0, false);
    assert.ok(rules(config).includes('V-pipeline.graph-4'));
    config = disconnect(setPrev(config, 'first_of', '*', 0, true), 'first_of', '*', 0);
    assert.deepEqual(config.nodes[1].inputs, []);
    config = setParam(config, 'smooth_boxes', 'filter', 'one_euro');
    assert.deepEqual(config.nodes[0].params, {filter: 'one_euro'});
    assert.deepEqual(setParam(config, 'smooth_boxes', 'filter', undefined).nodes[0].params, {});
});
