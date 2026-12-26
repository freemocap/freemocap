import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PerspectiveCamera, Vector3} from 'three';
import {calibrationViewpoint, type ViewedCamera} from './calibration-viewpoint';

const FOV = 75;

/** Where a point lands on the screen, -1 to 1 in both directions when it is visible. */
function onScreen(point: Vector3, viewpoint: ReturnType<typeof calibrationViewpoint>, up: Vector3, aspect: number): Vector3 {
    const camera = new PerspectiveCamera(FOV, aspect, 0.1, 1e6);
    camera.up.copy(up); camera.position.copy(viewpoint.eye); camera.lookAt(viewpoint.target); camera.updateMatrixWorld();
    return point.clone().project(camera);
}

/** Visible, and as large as the view allows. */
function assertAllVisible(cameras: ViewedCamera[], up: Vector3, aspect: number): void {
    const viewpoint = calibrationViewpoint(cameras, up, FOV, aspect);
    const reach = Math.max(...cameras.flatMap(({position}) => {
        const {x, y} = onScreen(position, viewpoint, up, aspect);
        return [Math.abs(x), Math.abs(y)];
    }));
    assert.ok(reach > 0.45, `the cameras reach only ${reach.toFixed(2)} of the way to the edge`);
    for (const {position, forward} of cameras) {
        for (const point of [position, position.clone().addScaledVector(forward, 300)]) {
            const {x, y, z} = onScreen(point, viewpoint, up, aspect);
            assert.ok(Math.abs(x) < 1 && Math.abs(y) < 1 && z < 1, `${point.toArray()} lands at ${x.toFixed(2)}, ${y.toFixed(2)}`);
        }
    }
}

const Z = new Vector3(0, 0, 1);
const looking = (x: number, y: number, z: number, at: Vector3): ViewedCamera => {
    const position = new Vector3(x, y, z);
    return {position, forward: at.clone().sub(position).normalize()};
};

test('cameras on one side of the room are seen from where they look, from above', () => {
    const subject = new Vector3(0, 0, 900);
    const cameras = [looking(-1500, 2500, 1500, subject), looking(0, 2900, 1500, subject), looking(1500, 2500, 1500, subject)];
    const {eye, target} = calibrationViewpoint(cameras, Z, FOV, 0.6);
    assert.ok(eye.y < target.y, 'on the far side of the subject, so that the cameras face the viewer');
    assert.ok(eye.z > 1500, 'above the cameras');
    for (const aspect of [0.4, 0.6, 1, 2]) assertAllVisible(cameras, Z, aspect);
});

test('cameras all around are seen whole', () => {
    const subject = new Vector3(0, 0, 900);
    const cameras = Array.from({length: 6}, (_, i) => looking(3000 * Math.cos(i * Math.PI / 3), 3000 * Math.sin(i * Math.PI / 3), 1800, subject));
    for (const aspect of [0.6, 1.5]) assertAllVisible(cameras, Z, aspect);
});

test('without a ground plane, up is where the first camera\'s image has it', () => {
    // The scene turns the calibration frame by a quarter: the first camera looks along z with its image up along x.
    const up = new Vector3(1, 0, 0);
    const cameras: ViewedCamera[] = [
        {position: new Vector3(0, 0, 0), forward: new Vector3(0, 0, 1)},
        {position: new Vector3(0, 1400, 300), forward: new Vector3(0, -0.5, 0.87).normalize()},
    ];
    const viewpoint = calibrationViewpoint(cameras, up, FOV, 0.6);
    assertAllVisible(cameras, up, 0.6);
    const above = cameras[0].position.clone().addScaledVector(up, 200);
    assert.ok(onScreen(above, viewpoint, up, 0.6).y > onScreen(cameras[0].position, viewpoint, up, 0.6).y);
});

test('parallel cameras and a single one still give a finite view', () => {
    const forward = new Vector3(0, 1, 0);
    for (const cameras of [[{position: new Vector3(), forward}], [{position: new Vector3(), forward}, {position: new Vector3(400, 0, 0), forward}]]) {
        const {eye, target} = calibrationViewpoint(cameras, Z, FOV, 1);
        assert.ok([...eye.toArray(), ...target.toArray()].every(Number.isFinite));
        assert.ok(eye.distanceTo(target) > 500 && eye.distanceTo(target) < 20000);
    }
});
