import {useCallback, useEffect, useRef} from 'react';
import {useThree} from '@react-three/fiber';
import type CameraControlsImpl from 'camera-controls';
import {Matrix4, PerspectiveCamera, Vector3} from 'three';
import {cameraPose, frustumCorners, labelPosition, type CalibrationView} from '../helpers/calibration-view';
import {workerDataStore} from '../WorkerDataStore';
import {calibrationViewpoint, imagesUp, showsAll, type ViewedCamera} from './calibration-viewpoint';

const CALIBRATION_TO_SCENE = new Matrix4().makeRotationZ(Math.PI / 2);
const Z_UP = new Vector3(0, 0, 1);
/** Radians by which up may be off before the view is turned, since turning it cannot be done smoothly. */
const TILT_LEFT_ALONE = 0.2;

const viewed = ({cameras}: CalibrationView): ViewedCamera[] => cameras.map(camera => {
    const pose = cameraPose(camera).premultiply(CALIBRATION_TO_SCENE);
    return {
        position: new Vector3().applyMatrix4(pose),
        forward: new Vector3(0, 0, 1).transformDirection(pose),
        up: new Vector3(0, -1, 0).transformDirection(pose),
        points: [new Vector3(), ...frustumCorners(camera.halfView), labelPosition()].map(point => point.applyMatrix4(pose)),
    };
});

/** Shows all cameras whenever there is another one, the ground plane is found or another calibration is shown. In between
 *  it follows cameras that the estimate moves out of view, unless the user has moved the view. At the end the view is
 *  what it was before. */
export function CalibrationFraming({view}: {view: CalibrationView}) {
    const controls = useThree(state => state.controls) as unknown as CameraControlsImpl | null;
    const camera = useThree(state => state.camera) as PerspectiveCamera;
    const latest = useRef(view);
    latest.current = view;
    const isUsers = useRef(false);
    const framedPath = useRef(view.calibrationPath);

    const frame = useCallback(() => {
        const cameras = viewed(latest.current), {onGroundPlane, calibrationPath} = latest.current;
        if (!controls || cameras.length === 0) return;
        const up = onGroundPlane ? Z_UP : imagesUp(cameras);
        const turns = onGroundPlane ? !camera.up.equals(up) : camera.up.angleTo(up) > TILT_LEFT_ALONE;
        if (turns) {
            camera.up.copy(up);
            controls.updateCameraUp();
        }
        const {eye, target} = calibrationViewpoint(cameras, camera.up, camera.fov, camera.aspect);
        // Another calibration has a frame of its own, so a way from here to there would mean nothing.
        const isSameFrame = framedPath.current === calibrationPath;
        void controls.setLookAt(eye.x, eye.y, eye.z, target.x, target.y, target.z, isSameFrame && !turns);
        framedPath.current = calibrationPath;
        isUsers.current = false;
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
    useEffect(frame, [frame, cameraIds, view.onGroundPlane, view.calibrationPath]);

    useEffect(() => {
        if (!isUsers.current && !showsAll(camera, viewed(view))) frame();
    }, [frame, camera, view]);

    useEffect(() => {
        if (!controls) return;
        const take = () => { isUsers.current = true; };
        controls.addEventListener('controlstart', take);
        controls.addEventListener('control', take);
        return () => {
            controls.removeEventListener('controlstart', take);
            controls.removeEventListener('control', take);
        };
    }, [controls]);

    useEffect(() => {
        const stops = [workerDataStore.subscribeToFitCamera(frame), workerDataStore.subscribeToResetCamera(frame)];
        return () => stops.forEach(stop => stop());
    }, [frame]);
    return null;
}
