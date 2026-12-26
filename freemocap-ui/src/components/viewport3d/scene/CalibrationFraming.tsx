import {useCallback, useEffect, useRef} from 'react';
import {useThree} from '@react-three/fiber';
import type CameraControlsImpl from 'camera-controls';
import {Matrix4, PerspectiveCamera, Vector3} from 'three';
import type {CalibrationView} from '../helpers/calibration-view';
import {workerDataStore} from '../WorkerDataStore';
import {calibrationViewpoint} from './calibration-viewpoint';

const CALIBRATION_TO_SCENE = new Matrix4().makeRotationZ(Math.PI / 2);
const Z_UP = new Vector3(0, 0, 1);
const FIRST_CAMERA_UP = new Vector3(0, -1, 0).transformDirection(CALIBRATION_TO_SCENE);

/** Shows all cameras whenever there is another one or the ground plane is found, and gives the view back at the end.
 *  In between it is the user's. */
export function CalibrationFraming({view}: {view: CalibrationView}) {
    const controls = useThree(state => state.controls) as unknown as CameraControlsImpl | null;
    const camera = useThree(state => state.camera) as PerspectiveCamera;
    const latest = useRef(view);
    latest.current = view;

    const frame = useCallback((smoothly: boolean) => {
        const {cameras, onGroundPlane} = latest.current;
        if (!controls || cameras.length === 0) return;
        const up = onGroundPlane ? Z_UP : FIRST_CAMERA_UP, turns = !camera.up.equals(up);
        if (turns) {
            camera.up.copy(up);
            controls.updateCameraUp();
        }
        const {eye, target} = calibrationViewpoint(cameras.map(({position, orientation}) => ({
            position: new Vector3(...position).applyMatrix4(CALIBRATION_TO_SCENE),
            forward: new Vector3(orientation[0][2], orientation[1][2], orientation[2][2]).transformDirection(CALIBRATION_TO_SCENE),
        })), up, camera.fov, camera.aspect);
        void controls.setLookAt(eye.x, eye.y, eye.z, target.x, target.y, target.z, smoothly && !turns);
    }, [controls, camera]);

    useEffect(() => {
        if (!controls) return;
        const eye = controls.getPosition(new Vector3()), target = controls.getTarget(new Vector3());
        return () => {
            camera.up.copy(Z_UP);
            controls.updateCameraUp();
            void controls.setLookAt(eye.x, eye.y, eye.z, target.x, target.y, target.z, false);
        };
    }, [controls, camera]);

    const cameraIds = view.cameras.map(({id}) => id).join();
    useEffect(() => frame(true), [frame, cameraIds, view.onGroundPlane]);

    useEffect(() => {
        const stops = [workerDataStore.subscribeToFitCamera(() => frame(true)), workerDataStore.subscribeToResetCamera(() => frame(true))];
        return () => stops.forEach(stop => stop());
    }, [frame]);
    return null;
}
