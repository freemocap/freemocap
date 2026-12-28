import {Bone, BufferGeometry, Color, Float32BufferAttribute, Matrix4, MeshStandardMaterial, Quaternion, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3} from 'three';
import type {ModelDefinition} from '@/services/server/transport/message-contract';
import type {ResolvedModelFrame} from '@/services/server/transport/frame-types';
import {finitePoint, prepareRows, XYZ_OFFSETS} from '../prepared-models';
import {classifyRegion} from '../RigidBodyBoneInstances';

const LEFT_HAND_MATERIAL_NAME = '__skelly_left_hand__';
const RIGHT_HAND_MATERIAL_NAME = '__skelly_right_hand__';
// Distinct sRGB coral-red and cobalt-blue tints for PBR lighting so hands read
// clearly as red/blue in front of the ribs without looking washed-out or neon.
const LEFT_HAND_HEX = '#4a86e8';
const RIGHT_HAND_HEX = '#d9534f';
const HAND_EMISSIVE_INTENSITY = 0.22;
// Matches CARPAL_ORIGIN -> MIDDLE_CMC length_proportion in human_skeleton/components/hand.yaml.
const CARPALS_AUTHORED_LENGTH = 0.015185;
// In skelly.json the carpal pebbles sit at z = 0.146..0.170 in lower_arm space
// (centered at wrist 0.1579), while the metacarpals start distally at *_cmc
// (z = +0.0152 in carpals space). Subtracting 0.1515 seats the carpals right
// between the wrist joint (z ≈ -0.005) and the metacarpal bases (z ≈ +0.019).
const CARPAL_REST_Z_OFFSET = 0.1515;
const LOWER_ARM_TO_CARPALS: Readonly<Record<string, string>> = {
    left_lower_arm: 'left_carpals',
    right_lower_arm: 'right_carpals',
};
const LOWER_ARM_TO_RADIUS: Readonly<Record<string, string>> = {
    left_lower_arm: 'left_radius',
    right_lower_arm: 'right_radius',
};
const EXTRA_CARPAL_BONES = ['left_carpals', 'right_carpals'] as const;
const EXTRA_RADIUS_BONES = ['left_radius', 'right_radius'] as const;

interface RadiusAnchors {
    proxLocal: Vector3;
    distLocal: Vector3;
    restDir: Vector3;
}

const _fallbackOffset = new Vector3();
const _zAxis = new Vector3(0, 0, 1);
const _zHumerus = new Vector3();
const _zForearm = new Vector3();
const _qSwing = new Quaternion();
const _qUlna = new Quaternion();
const _qPronated = new Quaternion();
const _pProx = new Vector3();
const _pDist = new Vector3();
const _currDir = new Vector3();
const _restDirWorld = new Vector3();

const LOWER_ARM_ROLE_ULNA = 0;
const LOWER_ARM_ROLE_RADIUS = 1;
const LOWER_ARM_ROLE_CARPAL = 2;

/** Classify each vertex of a lower_arm part into ulna (0), radius (1), or carpal (2),
 *  and compute the radius's proximal (capitellum) and distal (styloid) local anchors. */
function classifyLowerArmVertices(part: SkellyAsset['parts'][number]): {roles: Uint8Array; radiusAnchors: RadiusAnchors | null} {
    const vertexCount = part.positions.length / 3;
    const roles = new Uint8Array(vertexCount);
    const adj: number[][] = Array.from({length: vertexCount}, () => []);
    for (let i = 0; i < part.indices.length; i += 3) {
        const a = part.indices[i], b = part.indices[i + 1], c = part.indices[i + 2];
        adj[a].push(b, c); adj[b].push(a, c); adj[c].push(a, b);
    }
    const visited = new Uint8Array(vertexCount);
    const zThreshold = part.authoredLength * 0.5;
    const forearmIslands: {verts: number[]; minZ: number; maxZ: number}[] = [];
    for (let i = 0; i < vertexCount; i++) {
        if (visited[i]) continue;
        const queue = [i];
        visited[i] = 1;
        const island: number[] = [];
        let minZ = Infinity, maxZ = -Infinity;
        while (queue.length > 0) {
            const u = queue.pop()!;
            island.push(u);
            const z = part.positions[u * 3 + 2];
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
            for (const v of adj[u]) {
                if (!visited[v]) {visited[v] = 1; queue.push(v);}
            }
        }
        if (minZ > zThreshold) {
            for (const v of island) roles[v] = LOWER_ARM_ROLE_CARPAL;
        } else {
            forearmIslands.push({verts: island, minZ, maxZ});
        }
    }
    // Between the two forearm bones, the ulna extends proximally behind the elbow
    // (olecranon, minZ < 0) while the radius starts distally at the radial head (minZ > 0).
    let radiusAnchors: RadiusAnchors | null = null;
    if (forearmIslands.length >= 2) {
        forearmIslands.sort((a, b) => a.minZ - b.minZ);
        const radiusIsland = forearmIslands[forearmIslands.length - 1];
        for (const v of radiusIsland.verts) roles[v] = LOWER_ARM_ROLE_RADIUS;
        const proxLocal = new Vector3(), distLocal = new Vector3();
        let proxCount = 0, distCount = 0;
        const proxCut = radiusIsland.minZ + 0.015;
        const distCut = radiusIsland.maxZ - 0.015;
        for (const v of radiusIsland.verts) {
            const x = part.positions[v * 3], y = part.positions[v * 3 + 1], z = part.positions[v * 3 + 2];
            if (z <= proxCut) {proxLocal.x += x; proxLocal.y += y; proxLocal.z += z; proxCount++;}
            if (z >= distCut) {distLocal.x += x; distLocal.y += y; distLocal.z += z; distCount++;}
        }
        if (proxCount > 0 && distCount > 0) {
            proxLocal.divideScalar(proxCount);
            distLocal.divideScalar(distCount);
            const restDir = distLocal.clone().sub(proxLocal).normalize();
            radiusAnchors = {proxLocal, distLocal, restDir};
        }
    }
    return {roles, radiusAnchors};
}

function handSide(partName: string): 'left' | 'right' | null {
    if (classifyRegion(partName) !== 'hand') return null;
    if (partName.startsWith('left_')) return 'left';
    if (partName.startsWith('right_')) return 'right';
    return null;
}

function buildStandardMaterial(source: SkellyAsset['materials'][number]): MeshStandardMaterial {
    const values = source.inputs, color = values['Base Color'] as number[];
    const emission = values['Emission Color'] as number[];
    return new MeshStandardMaterial({name: source.name, color: new Color().setRGB(color[0], color[1], color[2]),
        metalness: values.Metallic as number, roughness: values.Roughness as number,
        opacity: values.Alpha as number, transparent: (values.Alpha as number) < 1,
        emissive: new Color().setRGB(emission[0], emission[1], emission[2]), emissiveIntensity: values['Emission Strength'] as number});
}

function applyHandTint(
    material: MeshStandardMaterial,
    base: SkellyAsset['materials'][number],
    hex: string | null,
): void {
    const values = base.inputs;
    const baseColor = values['Base Color'] as number[];
    if (hex !== null) {
        material.color.set(hex);
        material.emissive.set(hex);
        material.emissiveIntensity = HAND_EMISSIVE_INTENSITY;
        material.roughness = values.Roughness as number;
        material.metalness = values.Metallic as number;
    } else {
        const emission = values['Emission Color'] as number[];
        material.color.setRGB(baseColor[0], baseColor[1], baseColor[2]);
        material.emissive.setRGB(emission[0], emission[1], emission[2]);
        material.emissiveIntensity = values['Emission Strength'] as number;
        material.roughness = values.Roughness as number;
        material.metalness = values.Metallic as number;
    }
    material.needsUpdate = true;
}

export interface SkellyAsset {
    version: number;
    coordinateSystem: string;
    source: string;
    sourceSha256: string;
    landmarks: Record<string, number[]>;
    materials: {name: string; inputs: Record<string, number | number[]>}[];
    parts: {name: string; parent: string | null; authoredLength: number; restOrientation: number[];
        positions: number[]; indices: number[]; faceMaterials: number[]}[];
}

const close = (a: number, b: number) => Number.isFinite(a) && Math.abs(a - b) < 1e-6;

/** This artwork is bound to an explicit authored model, never to matching names alone. */
export function skellyCompatible(asset: SkellyAsset, model: ModelDefinition | undefined): boolean {
    if (!model || asset.version !== 1 || asset.coordinateSystem !== 'blender_x_right_y_forward_z_up') return false;
    const landmarks = new Map(model.landmarks.map(p => [p.name, p.rest_position]));
    for (const [name, expected] of Object.entries(asset.landmarks)) {
        const actual = landmarks.get(name);
        if (!actual || !expected.every((v, i) => close(actual[i], v))) return false;
    }
    const segments = new Map(model.segments.map(s => [s.name, s]));
    return asset.parts.every(part => {
        const segment = segments.get(part.name);
        if (!segment || segment.parent !== part.parent || !close(segment.length_proportion, part.authoredLength)) return false;
        // q and -q describe the same rotation.
        const sign = segment.rest_orientation.reduce((sum, v, i) => sum + v * part.restOrientation[i], 0) < 0 ? -1 : 1;
        return part.restOrientation.every((v, i) => close(segment.rest_orientation[i] * sign, v));
    });
}

export function createSkellyMesh(asset: SkellyAsset, options?: {handColors?: boolean}): SkinnedMesh {
    const positions: number[] = [], joints: number[] = [], weights: number[] = [];
    const baseMaterialCount = asset.materials.length;
    const leftHandMatIndex = baseMaterialCount;
    const rightHandMatIndex = baseMaterialCount + 1;
    let leftHandBaseMat = 0, rightHandBaseMat = 0;
    const triangles = Array.from({length: baseMaterialCount + 2}, () => [] as number[]);
    const carpalBoneIndexByName = new Map<string, number>();
    EXTRA_CARPAL_BONES.forEach((name, idx) => carpalBoneIndexByName.set(name, asset.parts.length + idx));
    const radiusBoneIndexByName = new Map<string, number>();
    EXTRA_RADIUS_BONES.forEach((name, idx) => radiusBoneIndexByName.set(name, asset.parts.length + EXTRA_CARPAL_BONES.length + idx));
    const radiusAnchorsByName: Record<string, RadiusAnchors> = {};
    asset.parts.forEach((part, bone) => {
        const offset = positions.length / 3;
        const carpalName = LOWER_ARM_TO_CARPALS[part.name];
        const radiusName = LOWER_ARM_TO_RADIUS[part.name];
        const split = carpalName ? classifyLowerArmVertices(part) : null;
        const carpalBone = carpalName ? carpalBoneIndexByName.get(carpalName)! : bone;
        const radiusBone = radiusName ? radiusBoneIndexByName.get(radiusName)! : bone;
        if (radiusName && split?.radiusAnchors) radiusAnchorsByName[radiusName] = split.radiusAnchors;
        const radiusProx = split?.radiusAnchors?.proxLocal ?? null;
        for (let i = 0; i < part.positions.length / 3; i++) {
            const role = split ? split.roles[i] : LOWER_ARM_ROLE_ULNA;
            let x = part.positions[i * 3];
            let y = part.positions[i * 3 + 1];
            let z = part.positions[i * 3 + 2];
            let targetBone = bone;
            if (role === LOWER_ARM_ROLE_CARPAL) {
                z -= CARPAL_REST_Z_OFFSET;
                targetBone = carpalBone;
            } else if (role === LOWER_ARM_ROLE_RADIUS && radiusProx !== null) {
                x -= radiusProx.x;
                y -= radiusProx.y;
                z -= radiusProx.z;
                targetBone = radiusBone;
            }
            positions.push(x, y, z);
            joints.push(targetBone, 0, 0, 0);
            weights.push(1, 0, 0, 0);
        }
        const side = handSide(part.name);
        const carpalSide = carpalName === 'left_carpals' ? 'left' : carpalName === 'right_carpals' ? 'right' : null;
        if (side === 'left' && part.faceMaterials.length > 0) leftHandBaseMat = part.faceMaterials[0];
        if (side === 'right' && part.faceMaterials.length > 0) rightHandBaseMat = part.faceMaterials[0];
        part.faceMaterials.forEach((material, face) => {
            const isCarpalFace = split !== null && split.roles[part.indices[face * 3]] === LOWER_ARM_ROLE_CARPAL;
            const faceSide = isCarpalFace ? carpalSide : side;
            const targetMaterial = faceSide === 'left' ? leftHandMatIndex : faceSide === 'right' ? rightHandMatIndex : material;
            for (let corner = 0; corner < 3; corner++) triangles[targetMaterial].push(offset + part.indices[face * 3 + corner]);
        });
    });
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('skinIndex', new Uint16BufferAttribute(joints, 4));
    geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
    geometry.setIndex(triangles.flat());
    let start = 0;
    triangles.forEach((indices, material) => {geometry.addGroup(start, indices.length, material); start += indices.length;});
    geometry.computeVertexNormals();
    const materials = asset.materials.map(buildStandardMaterial);
    const leftMat = buildStandardMaterial(asset.materials[leftHandBaseMat] ?? asset.materials[0]);
    leftMat.name = LEFT_HAND_MATERIAL_NAME;
    leftMat.userData.baseMaterialIndex = leftHandBaseMat;
    const rightMat = buildStandardMaterial(asset.materials[rightHandBaseMat] ?? asset.materials[0]);
    rightMat.name = RIGHT_HAND_MATERIAL_NAME;
    rightMat.userData.baseMaterialIndex = rightHandBaseMat;
    materials.push(leftMat, rightMat);
    const mesh = new SkinnedMesh(geometry, materials);
    applySkellyHandColors(mesh, asset, options?.handColors ?? false);
    const boneNames = [...asset.parts.map(part => part.name), ...EXTRA_CARPAL_BONES, ...EXTRA_RADIUS_BONES];
    const bones = boneNames.map(name => {const bone = new Bone(); bone.name = name; bone.scale.setScalar(0); mesh.add(bone); return bone;});
    mesh.bind(new Skeleton(bones, bones.map(() => new Matrix4())), new Matrix4());
    mesh.userData.radiusAnchors = radiusAnchorsByName;
    mesh.frustumCulled = false;
    mesh.name = 'Skelly artwork';
    return mesh;
}

export function applySkellyHandColors(mesh: SkinnedMesh, asset: SkellyAsset, enabled: boolean): void {
    const materials = mesh.material as MeshStandardMaterial[];
    for (const material of materials) {
        if (material.name !== LEFT_HAND_MATERIAL_NAME && material.name !== RIGHT_HAND_MATERIAL_NAME) continue;
        const base = asset.materials[material.userData.baseMaterialIndex as number] ?? asset.materials[0];
        const hex = !enabled ? null : material.name === LEFT_HAND_MATERIAL_NAME ? LEFT_HAND_HEX : RIGHT_HAND_HEX;
        applyHandTint(material, base, hex);
    }
}

export interface SkellyRows {origins: Int32Array; rotations: Int32Array; lengths: Int32Array}
export function prepareSkellyRows(asset: SkellyAsset, frame: ResolvedModelFrame): SkellyRows {
    const names = [...asset.parts.map(part => part.name), ...EXTRA_CARPAL_BONES];
    return {origins: prepareRows(frame.segmentOrigins?.names, names), rotations: prepareRows(frame.rotations?.boneNames, names),
        lengths: prepareRows(frame.segmentLengths?.names, names)};
}

/** Borrow current frame arrays for this call only; only the resulting bone transforms survive. */
export function updateSkellyPose(mesh: SkinnedMesh, asset: SkellyAsset, rows: SkellyRows, frame: ResolvedModelFrame): void {
    const origins = frame.segmentOrigins?.data, quaternions = frame.rotations?.worldQuaternions;
    const stride = frame.segmentOrigins?.stride ?? 3, coordinates = frame.segmentOrigins?.coordinateOffsets ?? XYZ_OFFSETS;
    const scalesXyz = frame.segmentLengths?.scalesXyz;
    let leftLowerArmIndex = -1, rightLowerArmIndex = -1;
    let leftUpperArmIndex = -1, rightUpperArmIndex = -1;
    for (let i = 0; i < asset.parts.length; i++) {
        const partName = asset.parts[i].name;
        if (partName === 'left_lower_arm') leftLowerArmIndex = i;
        else if (partName === 'right_lower_arm') rightLowerArmIndex = i;
        else if (partName === 'left_upper_arm') leftUpperArmIndex = i;
        else if (partName === 'right_upper_arm') rightUpperArmIndex = i;
        const bone = mesh.skeleton.bones[i], o = rows.origins[i] * stride, q = rows.rotations[i] * 4;
        const lengthRow = rows.lengths[i];
        const length = frame.segmentLengths?.data[lengthRow];
        const scale = length !== undefined ? length / asset.parts[i].authoredLength : frame.segmentLengths?.fittedScaleMm ?? frame.fittedScaleMm;
        if (!finitePoint(origins, o, coordinates) || !finitePoint(quaternions, q) || !Number.isFinite(quaternions?.[q + 3])
            || scale == null || !Number.isFinite(scale) || scale <= 0) {bone.scale.setScalar(0); continue;}
        bone.position.set(origins![o + coordinates[0]], origins![o + coordinates[1]], origins![o + coordinates[2]]);
        bone.quaternion.set(quaternions![q + 1], quaternions![q + 2], quaternions![q + 3], quaternions![q]);
        if (scalesXyz && lengthRow >= 0) {
            const sOff = lengthRow * 3;
            const sx = scalesXyz[sOff], sy = scalesXyz[sOff + 1], sz = scalesXyz[sOff + 2];
            if (Number.isFinite(sx) && sx > 0 && Number.isFinite(sy) && sy > 0 && Number.isFinite(sz) && sz > 0) {
                bone.scale.set(sx, sy, sz);
                continue;
            }
        }
        bone.scale.setScalar(scale);
    }
    // Decouple ulna (hinge-locked to humerus) and radius (proximal head pinned to elbow
    // capitellum, distal end sweeping with wrist pronation/supination).
    const radiusAnchorsByName = (mesh.userData.radiusAnchors ?? {}) as Record<string, RadiusAnchors>;
    const armSides = [
        {lowerIdx: leftLowerArmIndex, upperIdx: leftUpperArmIndex, radiusName: EXTRA_RADIUS_BONES[0], radiusBoneIdx: asset.parts.length + EXTRA_CARPAL_BONES.length},
        {lowerIdx: rightLowerArmIndex, upperIdx: rightUpperArmIndex, radiusName: EXTRA_RADIUS_BONES[1], radiusBoneIdx: asset.parts.length + EXTRA_CARPAL_BONES.length + 1},
    ];
    for (const side of armSides) {
        const radiusBone = mesh.skeleton.bones[side.radiusBoneIdx];
        if (!radiusBone) continue;
        const lowerBone = side.lowerIdx >= 0 ? mesh.skeleton.bones[side.lowerIdx] : undefined;
        const upperBone = side.upperIdx >= 0 ? mesh.skeleton.bones[side.upperIdx] : undefined;
        const anchors = radiusAnchorsByName[side.radiusName];
        if (!lowerBone || lowerBone.scale.z <= 0 || !anchors) {
            radiusBone.scale.setScalar(0);
            continue;
        }
        const scale = lowerBone.scale.z;
        _qPronated.copy(lowerBone.quaternion);
        if (upperBone && upperBone.scale.z > 0) {
            // Minimum-swing transport of humerus onto forearm Z-axis gives the
            // zero-pronation elbow hinge orientation for the ulna.
            _zHumerus.copy(_zAxis).applyQuaternion(upperBone.quaternion);
            _zForearm.copy(_zAxis).applyQuaternion(_qPronated);
            _qSwing.setFromUnitVectors(_zHumerus, _zForearm);
            _qUlna.copy(_qSwing).multiply(upperBone.quaternion).normalize();
            lowerBone.quaternion.copy(_qUlna);
        } else {
            _qUlna.copy(_qPronated);
        }
        // Radius proximal head sits on the elbow (ulna hinge frame); distal end
        // sweeps around the distal ulna with the pronated wrist frame.
        _pProx.copy(anchors.proxLocal).multiplyScalar(scale).applyQuaternion(_qUlna).add(lowerBone.position);
        _pDist.copy(anchors.distLocal).multiplyScalar(scale).applyQuaternion(_qPronated).add(lowerBone.position);
        _currDir.copy(_pDist).sub(_pProx);
        const currLen = _currDir.length();
        if (currLen > 1e-6) {
            _currDir.divideScalar(currLen);
            _restDirWorld.copy(anchors.restDir).applyQuaternion(_qPronated);
            _qSwing.setFromUnitVectors(_restDirWorld, _currDir);
            radiusBone.quaternion.copy(_qSwing).multiply(_qPronated).normalize();
        } else {
            radiusBone.quaternion.copy(_qPronated);
        }
        radiusBone.position.copy(_pProx);
        radiusBone.scale.setScalar(scale);
    }
    const lowerArmIndices = [leftLowerArmIndex, rightLowerArmIndex];
    for (let c = 0; c < EXTRA_CARPAL_BONES.length; c++) {
        const boneIdx = asset.parts.length + c;
        const bone = mesh.skeleton.bones[boneIdx];
        if (!bone) continue;
        const o = rows.origins[boneIdx] * stride, q = rows.rotations[boneIdx] * 4;
        const lengthRow = rows.lengths[boneIdx];
        const length = lengthRow >= 0 ? frame.segmentLengths?.data[lengthRow] : undefined;
        const lowerArmIdx = lowerArmIndices[c];
        const lowerArmBone = lowerArmIdx >= 0 ? mesh.skeleton.bones[lowerArmIdx] : undefined;
        const fallbackScale = lowerArmBone && lowerArmBone.scale.z > 0 ? lowerArmBone.scale.z : (frame.segmentLengths?.fittedScaleMm ?? frame.fittedScaleMm);
        const scale = length !== undefined && Number.isFinite(length) && length > 0
            ? length / CARPALS_AUTHORED_LENGTH
            : fallbackScale;
        if (finitePoint(origins, o, coordinates) && finitePoint(quaternions, q) && Number.isFinite(quaternions?.[q + 3])
            && scale != null && Number.isFinite(scale) && scale > 0) {
            bone.position.set(origins![o + coordinates[0]], origins![o + coordinates[1]], origins![o + coordinates[2]]);
            bone.quaternion.set(quaternions![q + 1], quaternions![q + 2], quaternions![q + 3], quaternions![q]);
            bone.scale.setScalar(scale);
        } else if (lowerArmBone && lowerArmBone.scale.z > 0 && lowerArmIdx >= 0) {
            // Hand dropped out while forearm is tracked: keep carpals attached at the distal wrist end.
            _fallbackOffset.set(0, 0, asset.parts[lowerArmIdx].authoredLength * lowerArmBone.scale.z).applyQuaternion(lowerArmBone.quaternion);
            bone.position.copy(lowerArmBone.position).add(_fallbackOffset);
            bone.quaternion.copy(lowerArmBone.quaternion);
            bone.scale.setScalar(lowerArmBone.scale.z);
        } else {
            bone.scale.setScalar(0);
        }
    }
}

export function disposeSkellyMesh(mesh: SkinnedMesh): void {
    mesh.geometry.dispose(); mesh.skeleton.dispose();
    for (const material of mesh.material as MeshStandardMaterial[]) material.dispose();
}
