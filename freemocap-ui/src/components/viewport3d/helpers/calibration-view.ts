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

/** What the 3D view shows while calibrating. Null for the normal scene. */
export interface CalibrationView {
    cameras: readonly CalibrationViewCamera[];
    /** The calibration stands on a ground plane, z up. Otherwise its frame is that of the first camera, y down. */
    onGroundPlane: boolean;
}
