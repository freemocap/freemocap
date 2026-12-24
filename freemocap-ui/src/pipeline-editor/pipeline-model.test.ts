// Run: npm test (tools/test-sdk-integration.mjs bundles every *.test.ts under src).
// Fixtures come from skellytracker: python freemocap-ui/tools/make-pipeline-editor-fixtures.py (see its docstring).
import assert from 'node:assert/strict';
import {test} from 'node:test';
import yaml from 'js-yaml';
import {
    addNode, connect, disconnect, type Grammar, nodeIdError, type NodeType, numberFor, paramRows, parsePipelineYaml, type PipelineConfig, type PipelineFormat,
    prevError, refType, removeNode, renameNode, setModel, setNodeDescription, setParam, setPrev, sourceNameError, toPipelineYaml, typesByName, versionError,
    withText, wouldCycle,
} from './pipeline-model';
import nodeTypes from './fixtures/node-types.json';
import examples from './fixtures/examples.json';
import formatFacts from './fixtures/format.json';

const types = typesByName(nodeTypes as NodeType[]);
const format = formatFacts as unknown as PipelineFormat;
const grammar: Grammar = {types, format};
const newPipeline = () => structuredClone(format.new_pipeline) as unknown as PipelineConfig;
const exported = Object.values(examples).filter(example => example.export).map(example => example.export as unknown as PipelineConfig);
const builtIn = (examples as Record<string, {export: unknown}>)['pipelines/yolox-rtmw-wholebody.pipeline.yaml'].export as PipelineConfig;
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

test('an output with two or more port types takes the type of its non-@prev any_from inputs', () => {
    assert.equal(refType(builtIn, grammar, 'box.value'), 'boxes');
    assert.equal(refType(builtIn, grammar, 'trigger.redetect'), 'flag');
    assert.equal(refType(addNode(builtIn, types.get('gate')!, 'loose'), grammar, 'loose.value'), undefined);
    assert.equal(refType(builtIn, grammar, 'carried_box.value'), 'boxes');
    assert.equal(refType(builtIn, grammar, 'frame.image'), 'image');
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
});

test('renaming a node follows every reference, including @prev ones', () => {
    const config = renameNode(builtIn, 'crop', 'box_filter');
    assert.equal(JSON.stringify(config).includes('"crop.'), false);
    assert.ok(JSON.stringify(config).includes('box_filter.boxes@prev'));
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

test('a param group shows the fields of its method, and an edit writes the nested object', () => {
    const type = types.get('smooth_keypoints')!;
    const start: PipelineConfig = addNode(newPipeline(), type, 'smooth');
    const rows = (config: PipelineConfig) => paramRows(type, config.nodes[0]);
    const change = (config: PipelineConfig, name: string, value: unknown) => {
        const row = rows(config).find(item => item.param.name === name)!;
        return setParam(config, 'smooth', row.target, row.next(value));
    };
    const names = (config: PipelineConfig) => rows(config).map(row => row.param.name).filter(name => name.startsWith('filter'));
    const oneEuro = ['filter.method', 'filter.min_cutoff', 'filter.beta', 'filter.d_cutoff'];
    assert.deepEqual(names(start), oneEuro);
    assert.equal(rows(start)[0].param.default, 'one_euro');
    assert.deepEqual(rows(start)[0].schema!.enum, ['one_euro', 'kalman']);
    let config = change(start, 'filter.beta', 0.5);
    assert.deepEqual(config.nodes[0].params, {filter: {method: 'one_euro', beta: 0.5}});
    assert.deepEqual(change(config, 'filter.beta', undefined).nodes[0].params, {filter: {method: 'one_euro'}});
    config = change(config, 'filter.method', 'kalman');
    assert.deepEqual(config.nodes[0].params, {filter: {method: 'kalman'}});
    assert.deepEqual(names(config), ['filter.method', 'filter.process_noise_pos', 'filter.process_noise_vel', 'filter.measurement_noise']);
    assert.deepEqual(change(config, 'filter.method', undefined).nodes[0].params, {});
    // The flat form of an older file still shows, so that it can be corrected.
    assert.equal(rows(setParam(start, 'smooth', 'filter', 'one_euro'))[0].value, 'one_euro');
});

test('the optional pipeline name is set, and empty text removes the key', () => {
    assert.equal(withText(newPipeline(), 'name', 'My pipeline').name, 'My pipeline');
    assert.equal('name' in withText(builtIn, 'name', ''), false);
});

test('nodes are added, wired and set, and each edit can be taken back', () => {
    let config = addNode(newPipeline(), types.get('smooth_boxes')!, 'smooth');
    config = addNode(config, types.get('first_of')!, 'first');
    config = connect(config, {node: 'smooth', port: 'boxes', prev: true}, 'first', '*');
    config = connect(config, {node: 'first', port: 'value', prev: false}, 'smooth', 'boxes');
    assert.deepEqual(config.nodes.map(node => node.inputs), [{boxes: 'first.value'}, ['smooth.boxes@prev']]);
    assert.match(prevError(config, grammar, 'first', 'smooth.boxes@prev')!, /loop/, 'this frame would close the loop');
    assert.equal(prevError(config, grammar, 'smooth', 'first.value'), null);
    assert.match(prevError(builtIn, grammar, 'crop', 'frame.image')!, /image port/);
    config = disconnect(setPrev(config, 'smooth', 'boxes', 0, true), 'first', '*', 0);
    assert.deepEqual(config.nodes.map(node => node.inputs), [{boxes: 'first.value@prev'}, []]);
    config = setParam(config, 'smooth', 'reset_after_ms', 250);
    assert.deepEqual(config.nodes[0].params, {reset_after_ms: 250});
    assert.deepEqual(setParam(config, 'smooth', 'reset_after_ms', undefined).nodes[0].params, {});
});

test('names and versions that Tracker refuses cannot be typed', () => {
    for (const bad of ['frame', 'pipeline', 'crop', 'Crop', '../up', '1st', '']) assert.ok(nodeIdError(builtIn, format, bad), bad);
    assert.equal(nodeIdError(builtIn, format, 'crop_2'), null);
    for (const bad of ['skellytracker', 'My Lab', '-lab', '']) assert.ok(sourceNameError(format, bad), bad);
    assert.equal(sourceNameError(format, 'my-lab'), null);
    for (const bad of ['one', '1.', 'v 1', '']) assert.ok(versionError(format, bad), bad);
    for (const good of ['0.1.0', '2.0.0-alpha.2', '1.0rc1']) assert.equal(versionError(format, good), null, good);
});

test('a number field stays in the range of its schema', () => {
    assert.equal(numberFor({type: 'number', minimum: 0, maximum: 1}, '7'), 1);
    assert.equal(numberFor({type: 'integer', minimum: 1}, '-2.6'), 1);
    assert.equal(numberFor({type: 'number', exclusiveMinimum: 0}, '0'), undefined);
    assert.equal(numberFor({type: 'number'}, 'x'), undefined);
});

test('another model removes the values that belong to the old model', () => {
    const type = types.get('onnx_model')!;
    let config = addNode(newPipeline(), type, 'model');
    for (const [name, value] of Object.entries({key: 'a@lab', size: 'l', precision: 'fp16', confidence: 0.4})) config = setParam(config, 'model', name, value);
    assert.deepEqual(setModel(config, 'model', type, 'b@lab').nodes[0].params, {key: 'b@lab', confidence: 0.4});
});
