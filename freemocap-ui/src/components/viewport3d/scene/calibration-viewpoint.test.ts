import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PerspectiveCamera, Vector3} from 'three';
import {calibrationViewpoint, imagesUp, showsAll, type ViewedCamera} from './calibration-viewpoint';

const FOV = 75;

function lookingFrom(viewpoint: ReturnType<typeof calibrationViewpoint>, up: Vector3, aspect: number): PerspectiveCamera {
    const camera = new PerspectiveCamera(FOV, aspect, 0.1, 1e6);
    camera.up.copy(up); camera.position.copy(viewpoint.eye); camera.lookAt(viewpoint.target); camera.updateMatrixWorld();
    return camera;
}

/** Where a point lands on the screen, -1 to 1 in both directions when it is visible. */
const onScreen = (point: Vector3, viewpoint: ReturnType<typeof calibrationViewpoint>, up: Vector3, aspect: number): Vector3 =>
    point.clone().project(lookingFrom(viewpoint, up, aspect));

/** Visible, and as large as the view allows. */
function assertAllVisible(cameras: ViewedCamera[], up: Vector3, aspect: number): void {
    const viewpoint = calibrationViewpoint(cameras, up, FOV, aspect);
    const reach = Math.max(...cameras.flatMap(({position}) => {
        const {x, y} = onScreen(position, viewpoint, up, aspect);
        return [Math.abs(x), Math.abs(y)];
    }));
    assert.ok(reach > 0.45, `the cameras reach only ${reach.toFixed(2)} of the way to the edge`);
    for (const point of cameras.flatMap(({points}) => points)) {
        const {x, y, z} = onScreen(point, viewpoint, up, aspect);
        assert.ok(Math.abs(x) < 0.85 && Math.abs(y) < 0.85 && z < 1, `${point.toArray()} lands at ${x.toFixed(2)}, ${y.toFixed(2)}`);
    }
}

const Z = new Vector3(0, 0, 1);
const drawn = (position: Vector3, forward: Vector3, up: Vector3): ViewedCamera => ({position, forward, up,
    points: [position, position.clone().addScaledVector(forward, 300), position.clone().addScaledVector(up, 260)]});
const looking = (x: number, y: number, z: number, at: Vector3): ViewedCamera => {
    const position = new Vector3(x, y, z), forward = at.clone().sub(position).normalize();
    return drawn(position, forward, Z.clone().addScaledVector(forward, -forward.dot(Z)).normalize());
};

test('cameras on one side of the room are seen from where they look, from above', () => {
    const subject = new Vector3(0, 0, 900);
    const cameras = [looking(-1500, 2500, 1500, subject), looking(0, 2900, 1500, subject), looking(1500, 2500, 1500, subject)];
    const {eye, target} = calibrationViewpoint(cameras, Z, FOV, 0.6);
    assert.ok(eye.y < target.y, 'on the far side of the subject, so that the cameras face the viewer');
    assert.ok(eye.z > 1500, 'above the cameras');
    for (const aspect of [0.4, 0.6, 1, 2]) assertAllVisible(cameras, Z, aspect);
});

test('cameras high above one side that look steeply down are still seen from where they look', () => {
    const cameras = [-1500, 0, 1500].map(x => looking(x, 650, 2600, new Vector3(0, 0, 0)));
    const {eye, target} = calibrationViewpoint(cameras, Z, FOV, 0.6);
    assert.ok(eye.y < target.y - 500, 'on the far side of the subject');
    assertAllVisible(cameras, Z, 0.6);
});

test('cameras all around are seen whole', () => {
    const subject = new Vector3(0, 0, 900);
    const cameras = Array.from({length: 6}, (_, i) => looking(3000 * Math.cos(i * Math.PI / 3), 3000 * Math.sin(i * Math.PI / 3), 1800, subject));
    for (const aspect of [0.6, 1.5]) assertAllVisible(cameras, Z, aspect);
});

test('without a ground plane, up is what it is in most images, whichever camera the calibration starts from', () => {
    // One camera lies on its side and stands at the origin of the calibration, two are upright.
    const up = new Vector3(1, 0, 0);
    const cameras: ViewedCamera[] = [
        drawn(new Vector3(0, 0, 0), new Vector3(0, 0, 1), new Vector3(0, 1, 0)),
        drawn(new Vector3(0, 1400, 300), new Vector3(0, -0.5, 0.87).normalize(), up),
        drawn(new Vector3(0, -1400, 300), new Vector3(0, 0.5, 0.87).normalize(), up),
    ];
    const found = imagesUp(cameras);
    assert.ok(found.angleTo(up) < 0.5 && Math.abs(found.length() - 1) < 1e-9, `${found.toArray()}`);
    assert.deepEqual(imagesUp([...cameras].reverse()).toArray(), found.toArray());
    assertAllVisible(cameras, found, 0.6);
    const viewpoint = calibrationViewpoint(cameras, found, FOV, 0.6);
    const above = cameras[1].position.clone().addScaledVector(up, 200);
    assert.ok(onScreen(above, viewpoint, found, 0.6).y > onScreen(cameras[1].position, viewpoint, found, 0.6).y);
});

test('images that contradict each other still give an up', () => {
    const opposite = [1, -1].map(way => drawn(new Vector3(way, 0, 0), new Vector3(0, 0, 1), new Vector3(0, way, 0)));
    assert.deepEqual(imagesUp(opposite).toArray(), [0, 1, 0]);
});

test('it is noticed when a camera leaves the view', () => {
    const subject = new Vector3(0, 0, 900);
    const cameras = [looking(-1500, 2500, 1500, subject), looking(1500, 2500, 1500, subject)];
    const view = lookingFrom(calibrationViewpoint(cameras, Z, FOV, 0.6), Z, 0.6);
    assert.equal(showsAll(view, cameras), true);
    assert.equal(showsAll(view, [cameras[0], looking(4000, 2500, 1500, subject)]), false, 'at the side');
    assert.equal(showsAll(view, [cameras[0], looking(0, -9000, 6000, subject)]), false, 'behind');
});

test('parallel cameras and a single one still give a finite view', () => {
    const [first, second] = [0, 400].map(x => drawn(new Vector3(x, 0, 0), new Vector3(0, 1, 0), Z));
    for (const cameras of [[first], [first, second]]) {
        const {eye, target} = calibrationViewpoint(cameras, Z, FOV, 1);
        assert.ok([...eye.toArray(), ...target.toArray()].every(Number.isFinite));
        assert.ok(eye.distanceTo(target) > 500 && eye.distanceTo(target) < 20000);
    }
});
