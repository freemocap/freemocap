import {MathUtils, Matrix3, Vector3, type PerspectiveCamera} from 'three';

export interface ViewedCamera {
    position: Vector3;
    /** Where it looks, unit length. */
    forward: Vector3;
    /** Up in its image, unit length. */
    up: Vector3;
    /** The outermost points of what is drawn of it. */
    points: readonly Vector3[];
}

/** How much of the view the cameras may fill. */
const FILL = 0.8;
/** How far away the subject is assumed to be as long as the cameras do not look at a common point. */
const SUBJECT_MM = 2000;
/** The board is moved about this far around it. */
const AROUND_SUBJECT_MM = 500;
/** The share of the cameras' directions that is left in their sum. With less they cancel out and it says nothing. */
const AGREEMENT = 0.3;

const sumOf = (vectors: readonly Vector3[]): Vector3 => vectors.reduce((sum, vector) => sum.add(vector), new Vector3());

/** Up as the images have it together, for a calibration without a ground plane. */
export function imagesUp(cameras: readonly ViewedCamera[]): Vector3 {
    const sum = sumOf(cameras.map(({up}) => up));
    return sum.length() > AGREEMENT * cameras.length ? sum.normalize() : cameras[0].up.clone();
}

export const showsAll = (view: PerspectiveCamera, cameras: readonly ViewedCamera[]): boolean =>
    cameras.flatMap(({points}) => points).every(point => {
        const {x, y, z} = point.clone().project(view);
        return Math.abs(x) <= 1 && Math.abs(y) <= 1 && z <= 1;
    });

/** The point closest to all lines of sight, held near the usual distance when they are almost parallel. */
function commonSubject(cameras: readonly ViewedCamera[]): Vector3 {
    const normal = new Matrix3().set(0, 0, 0, 0, 0, 0, 0, 0, 0), sum = new Vector3(), hold = 0.02;
    for (const {position, forward: {x, y, z}, forward} of cameras) {
        const across = new Matrix3().set(1 - x * x, -x * y, -x * z, -x * y, 1 - y * y, -y * z, -x * z, -y * z, 1 - z * z);
        sum.add(position.clone().applyMatrix3(across));
        sum.addScaledVector(position.clone().addScaledVector(forward, SUBJECT_MM), hold);
        for (let i = 0; i < 9; i++) normal.elements[i] += across.elements[i] + (i % 4 === 0 ? hold : 0);
    }
    return sum.applyMatrix3(normal.invert());
}

/** From where to look so that every camera is in view and faces the viewer: beyond the subject, looking back from above. */
export function calibrationViewpoint(
    cameras: readonly ViewedCamera[], up: Vector3, fovDegrees: number, aspect: number,
): {eye: Vector3; target: Vector3} {
    const subject = commonSubject(cameras);
    const points = [
        ...[-AROUND_SUBJECT_MM, AROUND_SUBJECT_MM].flatMap(way => [0, 1, 2].map(axis =>
            subject.clone().setComponent(axis, subject.getComponent(axis) + way))),
        ...cameras.flatMap(({points}) => points),
    ];

    const level = (direction: Vector3) => direction.clone().addScaledVector(up, -direction.dot(up));
    const sides = cameras.map(({forward}) => level(forward)), together = sumOf(sides);
    const oneSided = together.length() > AGREEMENT * sides.reduce((sum, side) => sum + side.length(), 0);
    const side = oneSided ? together : sides[0].clone().negate();
    if (side.lengthSq() < 1e-6) side.copy(level(new Vector3(up.z, up.x, up.y)));
    const elevation = MathUtils.degToRad(oneSided ? 30 : 45);

    const back = side.normalize().multiplyScalar(Math.cos(elevation)).addScaledVector(up, Math.sin(elevation));
    const right = up.clone().cross(back).normalize(), above = back.clone().cross(right);
    const slope = FILL * Math.tan(MathUtils.degToRad(fovDegrees / 2));
    // The closest place on this side from which the points stay within the view in one direction, and its middle.
    const fit = (across: Vector3, slope: number): {middle: number; distance: number} => {
        const reach = (sign: number) => Math.max(...points.map(point => point.dot(back) + sign * point.dot(across) / slope));
        return {middle: (reach(1) - reach(-1)) * slope / 2, distance: (reach(1) + reach(-1)) / 2};
    };
    const horizontal = fit(right, slope * aspect), vertical = fit(above, slope);
    const target = new Vector3().addScaledVector(right, horizontal.middle).addScaledVector(above, vertical.middle)
        .addScaledVector(back, subject.dot(back));
    const distance = Math.max(horizontal.distance, vertical.distance) - subject.dot(back);
    return {eye: target.clone().addScaledVector(back, distance), target};
}
