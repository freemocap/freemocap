// Bundle with esbuild --platform=node --format=esm; run with node --test.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Vector3} from 'three';
import asset from './skelly.json';
import {applySkellyHandColors, createSkellyMesh, disposeSkellyMesh, prepareSkellyRows, skellyCompatible, updateSkellyPose} from './skelly-binding';
import type {ResolvedModelFrame} from '@/services/server/transport/frame-types';
import type {ModelDefinition} from '@/services/server/transport/message-contract';
import {prepareModels, preparedModelsMatch} from '../prepared-models';

function definition(): ModelDefinition {
    return {model_id: 'fixture', scale_reference_name: 'body_height', segments: asset.parts.map(p => ({name: p.name, parent: p.parent, primary_axis: 'z',
        rest_orientation: p.restOrientation as [number, number, number, number], length_proportion: p.authoredLength, is_fully_specified: true})),
        landmarks: Object.entries(asset.landmarks).map(([name, rest_position]) => ({name, rest_position: rest_position as [number, number, number]})),
        connections: [], landmark_groups: [], landmark_connections: []};
}
function frame(): ResolvedModelFrame {
    const names = asset.parts.map(p => p.name);
    return {modelId: 'fixture', instanceId: 0, fittedScaleMm: 1000,
        segmentOrigins: {names, data: new Float32Array(names.length * 3), stride: 3},
        rotations: {boneNames: names, worldQuaternions: Float32Array.from(names.flatMap(() => [1, 0, 0, 0]))},
        segmentLengths: {names, data: Float32Array.from(asset.parts.map(p => p.authoredLength * 1000)), fittedScaleMm: 1000},
    } as unknown as ResolvedModelFrame;
}

test('artwork compatibility checks geometry, hierarchy and rest rotations, not names alone', () => {
    const model = definition();
    assert.equal(skellyCompatible(asset, model), true);
    model.segments[0].rest_orientation = model.segments[0].rest_orientation.map(v => -v) as [number, number, number, number];
    assert.equal(skellyCompatible(asset, model), true);
    model.landmarks[0].rest_position = [99, 99, 99];
    assert.equal(skellyCompatible(asset, model), false);
    assert.equal(skellyCompatible(asset, undefined), false);
    const changed = definition(); changed.segments[0].parent = 'different';
    assert.equal(skellyCompatible(asset, changed), false);
});

test('rigid GPU binding preserves material triangles and maps vertices through saved world pose', () => {
    const mesh = createSkellyMesh(asset), current = frame(), rows = prepareSkellyRows(asset, current);
    assert.equal(mesh.skeleton.bones.length, 59);
    assert.equal(mesh.geometry.groups.length, 5);
    assert.equal(mesh.geometry.index!.count, asset.parts.reduce((sum, p) => sum + p.indices.length, 0));
    current.segmentOrigins!.data.set([17, 23, 41]);
    const half = Math.sqrt(0.5);
    current.rotations!.worldQuaternions!.set([half, 0, 0, half]);
    current.segmentLengths!.data[0] = asset.parts[0].authoredLength * 1500;
    updateSkellyPose(mesh, asset, rows, current);
    mesh.updateMatrixWorld(true); mesh.skeleton.update();
    const original = new Vector3().fromBufferAttribute(mesh.geometry.attributes.position, 0);
    const actual = mesh.applyBoneTransform(0, original.clone());
    const expected = new Vector3(-original.y * 1500 + 17, original.x * 1500 + 23, original.z * 1500 + 41);
    assert.ok(actual.distanceTo(expected) < 0.001, `${actual.toArray()} vs ${expected.toArray()}`);
    const geometry = mesh.geometry.attributes.position.array;
    current.segmentLengths!.data[0] *= 0.5;
    updateSkellyPose(mesh, asset, rows, current);
    assert.equal(mesh.geometry.attributes.position.array, geometry, 'scale changes must not rebuild vertices');
    current.segmentOrigins!.data[0] = NaN;
    updateSkellyPose(mesh, asset, rows, current);
    assert.equal(mesh.skeleton.bones[0].scale.x, 0);
    assert.ok(mesh.skeleton.bones[1].scale.x > 0);
    disposeSkellyMesh(mesh);
});

test('row permutations and absent rotations never attach to the wrong segment', () => {
    const mesh = createSkellyMesh(asset), current = frame();
    current.segmentOrigins!.names = [...current.segmentOrigins!.names].reverse();
    current.segmentOrigins!.data.set([100, 200, 300]);
    const rows = prepareSkellyRows(asset, current);
    updateSkellyPose(mesh, asset, rows, current);
    assert.deepEqual(mesh.skeleton.bones[asset.parts.length - 1]!.position.toArray(), [100, 200, 300]);
    current.rotations = null;
    updateSkellyPose(mesh, asset, prepareSkellyRows(asset, current), current);
    assert.ok(mesh.skeleton.bones.every(b => b.scale.x === 0));
    disposeSkellyMesh(mesh);
});

test('model replacements rebuild bindings and disposal releases geometry, materials and bone texture', () => {
    const current = frame(), model = definition(), definitions = new Map([['fixture', model]]);
    const prepared = prepareModels([current], definitions);
    assert.equal(preparedModelsMatch(prepared, [current], definitions), true);
    definitions.set('fixture', {...model});
    assert.equal(preparedModelsMatch(prepared, [current], definitions), false);
    const mesh = createSkellyMesh(asset);
    let geometries = 0, materials = 0, textures = 0;
    mesh.geometry.addEventListener('dispose', () => geometries++);
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) material.addEventListener('dispose', () => materials++);
    mesh.skeleton.computeBoneTexture();
    mesh.skeleton.boneTexture!.addEventListener('dispose', () => textures++);
    disposeSkellyMesh(mesh);
    assert.deepEqual([geometries, materials, textures], [1, 5, 1]);
});

test('CPU pose update cost and asset topology remain bounded without rebuilding geometry', () => {
    const mesh = createSkellyMesh(asset), current = frame(), rows = prepareSkellyRows(asset, current);
    const geometry = mesh.geometry.attributes.position.array;
    for (let i = 0; i < 100; i++) updateSkellyPose(mesh, asset, rows, current);
    const started = performance.now();
    for (let i = 0; i < 10000; i++) updateSkellyPose(mesh, asset, rows, current);
    const mean = (performance.now() - started) / 10000;
    console.log(`Skelly CPU transform preparation: ${mean.toFixed(4)} ms/frame for ${asset.parts.length} parts; excludes WebGL/GPU`);
    assert.equal(mesh.geometry.attributes.position.array, geometry);
    // The source's 20,011 polygons include 406 quads and three eight-sided faces.
    assert.equal(mesh.geometry.index!.count / 3, 20432);
    assert.equal(mesh.geometry.groups.length, 5);
    disposeSkellyMesh(mesh);
});

test('handColors tints right-hand bones red and left-hand bones blue with slight emission, and restores cleanly when off', () => {
    const mesh = createSkellyMesh(asset, {handColors: true});
    const materials = mesh.material as import('three').MeshStandardMaterial[];
    const left = materials.find(m => m.name === '__skelly_left_hand__')!;
    const right = materials.find(m => m.name === '__skelly_right_hand__')!;
    assert.ok(left && right);
    assert.ok(left.color.b > left.color.r && right.color.r > right.color.b);
    assert.ok(left.emissiveIntensity > 0 && right.emissiveIntensity > 0);
    const tintedLeftHex = left.color.getHexString();
    const tintedRightHex = right.color.getHexString();
    applySkellyHandColors(mesh, asset, false);
    assert.equal(left.emissive.getHexString(), '000000');
    assert.equal(right.emissive.getHexString(), '000000');
    assert.notEqual(left.color.getHexString(), tintedLeftHex);
    assert.notEqual(right.color.getHexString(), tintedRightHex);
    disposeSkellyMesh(mesh);
});

test('carpal pebbles split from lower_arm onto left_carpals/right_carpals and follow palm orientation', () => {
    const mesh = createSkellyMesh(asset);
    const leftCarpalsIdx = mesh.skeleton.bones.findIndex(b => b.name === 'left_carpals');
    const rightCarpalsIdx = mesh.skeleton.bones.findIndex(b => b.name === 'right_carpals');
    assert.ok(leftCarpalsIdx >= 0 && rightCarpalsIdx >= 0);
    const skinIndices = mesh.geometry.attributes.skinIndex;
    let leftCarpalVerts = 0, rightCarpalVerts = 0;
    for (let i = 0; i < skinIndices.count; i++) {
        const j = skinIndices.getX(i);
        if (j === leftCarpalsIdx) leftCarpalVerts++;
        else if (j === rightCarpalsIdx) rightCarpalVerts++;
    }
    assert.ok(leftCarpalVerts > 50 && rightCarpalVerts > 50, `expected carpal verts, got L=${leftCarpalVerts} R=${rightCarpalVerts}`);
    const names = [...asset.parts.map(p => p.name), 'left_carpals', 'right_carpals'];
    const current = {
        modelId: 'fixture', instanceId: 0, fittedScaleMm: 1000,
        segmentOrigins: {names, data: new Float32Array(names.length * 3), stride: 3},
        rotations: {boneNames: names, worldQuaternions: Float32Array.from(names.flatMap(() => [1, 0, 0, 0]))},
        segmentLengths: {names, data: Float32Array.from([...asset.parts.map(p => p.authoredLength * 1000), 15.185, 15.185]), fittedScaleMm: 1000},
    } as unknown as ResolvedModelFrame;
    const half = Math.sqrt(0.5);
    current.segmentOrigins!.data.set([10, 20, 30], (names.length - 2) * 3);
    current.rotations!.worldQuaternions!.set([half, 0, 0, half], (names.length - 2) * 4);
    const rows = prepareSkellyRows(asset, current);
    updateSkellyPose(mesh, asset, rows, current);
    assert.deepEqual(mesh.skeleton.bones[leftCarpalsIdx].position.toArray(), [10, 20, 30]);
    assert.ok(Math.abs(mesh.skeleton.bones[leftCarpalsIdx].quaternion.z - half) < 1e-6);
    disposeSkellyMesh(mesh);
});

test('ulna stays hinge-locked to humerus while radius crosses over during pronation', () => {
    const mesh = createSkellyMesh(asset);
    const leftLowerIdx = mesh.skeleton.bones.findIndex(b => b.name === 'left_lower_arm');
    const leftRadiusIdx = mesh.skeleton.bones.findIndex(b => b.name === 'left_radius');
    assert.ok(leftLowerIdx >= 0 && leftRadiusIdx >= 0);
    const names = [...asset.parts.map(p => p.name), 'left_carpals', 'right_carpals'];
    const current = {
        modelId: 'fixture', instanceId: 0, fittedScaleMm: 1000,
        segmentOrigins: {names, data: new Float32Array(names.length * 3), stride: 3},
        rotations: {boneNames: names, worldQuaternions: Float32Array.from(names.flatMap(() => [1, 0, 0, 0]))},
        segmentLengths: {names, data: Float32Array.from([...asset.parts.map(p => p.authoredLength * 1000), 15.185, 15.185]), fittedScaleMm: 1000},
    } as unknown as ResolvedModelFrame;
    const rows = prepareSkellyRows(asset, current);
    // Pronate left_lower_arm by 120° around its Z axis while left_upper_arm stays at identity.
    const angle = (120 * Math.PI) / 180;
    current.rotations!.worldQuaternions!.set([Math.cos(angle / 2), 0, 0, Math.sin(angle / 2)], leftLowerIdx * 4);
    updateSkellyPose(mesh, asset, rows, current);
    // Ulna (left_lower_arm bone) stays at identity (hinge-locked to humerus, zero pronation roll).
    assert.ok(Math.abs(mesh.skeleton.bones[leftLowerIdx].quaternion.z) < 1e-6);
    // Radius rolls with pronation and tilts across the forearm rather than staying parallel.
    const radiusQ = mesh.skeleton.bones[leftRadiusIdx].quaternion;
    assert.ok(Math.abs(radiusQ.z) > 0.5, `expected radius to pronate, got q.z=${radiusQ.z}`);
    disposeSkellyMesh(mesh);
});
