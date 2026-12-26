import {Matrix4, Vector3} from 'three';

const FRUSTUM_MM = 300;
const LABEL_ABOVE_MM = 260;

/** One camera of the calibration view, as the 3D worker draws it. */
export interface CalibrationViewCamera {
    id: string;
    label: string;
    /** Hex. */
    color: string;
    seesBoard: boolean;
    /** Calibration frame, mm. */
    position: readonly [number, number, number];
    /** Rows of the rotation from camera to calibration frame. */
    orientation: readonly (readonly [number, number, number])[];
    /** Half the image's width and height at unit depth. */
    halfView: readonly [number, number];
    /** x, y, z in mm of where single frames of the recording put this camera. */
    positionEstimates: Float32Array;
}

/** From the camera, with x to the right, y down and z forward, to the calibration frame. */
export const cameraPose = ({position, orientation: [x, y, z]}: CalibrationViewCamera): Matrix4 => new Matrix4().set(
    x[0], x[1], x[2], position[0], y[0], y[1], y[2], position[1], z[0], z[1], z[2], position[2], 0, 0, 0, 1,
);

/** Where the corners of its image are drawn, in the camera's own frame. */
export const frustumCorners = ([halfWidth, halfHeight]: CalibrationViewCamera['halfView']): Vector3[] =>
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([right, down]) =>
        new Vector3(right * halfWidth, down * halfHeight, 1).multiplyScalar(FRUSTUM_MM));

export const labelPosition = (): Vector3 => new Vector3(0, -LABEL_ABOVE_MM, 0);

/** What the 3D view shows while calibrating. Null for the normal scene. */
export interface CalibrationView {
    cameras: readonly CalibrationViewCamera[];
    /** The calibration stands on a ground plane, z up. Otherwise its frame is that of one of the cameras. */
    onGroundPlane: boolean;
    /** The calibration that puts them there, null for the estimate of the recording. Each has a frame of its own. */
    calibrationPath: string | null;
}
