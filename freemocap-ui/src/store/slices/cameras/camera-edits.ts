import type {AppThunk} from '../../root-state-types';
import {cameraDesiredConfigUpdated, cameraRealtimeToggled} from './cameras-slice';
import {type Camera, type CameraConfig, EXPOSURE_MAX, EXPOSURE_MIN, ROTATION_OPTIONS} from './cameras-types';

export const isAutoExposed = ({desiredConfig}: Camera): boolean => desiredConfig.exposure_mode === 'AUTO';

/** What all of these cameras have in common, undefined where they differ. */
export function commonValue<T>(cameras: Camera[], of: (camera: Camera) => T): T | undefined {
    return cameras.length > 0 && cameras.every(camera => of(camera) === of(cameras[0])) ? of(cameras[0]) : undefined;
}

export const editCameras = (cameras: Camera[], config: Partial<CameraConfig>): AppThunk => dispatch => {
    for (const {id} of cameras) dispatch(cameraDesiredConfigUpdated({cameraId: id, config}));
};

/** Every camera goes one step on from its own exposure. One on Auto has none to go on from. */
export const stepExposure = (cameras: Camera[], step: 1 | -1): AppThunk => dispatch => {
    for (const camera of cameras) {
        if (isAutoExposed(camera)) continue;
        const exposure = Math.max(EXPOSURE_MIN, Math.min(EXPOSURE_MAX, camera.desiredConfig.exposure + step));
        dispatch(editCameras([camera], {exposure}));
    }
};

/** A quarter turn to the right, or with -1 to the left. */
export const rotateCameras = (cameras: Camera[], quarters: 1 | -1): AppThunk => dispatch => {
    for (const camera of cameras) {
        const next = (ROTATION_OPTIONS.indexOf(camera.desiredConfig.rotation) + quarters + 4) % 4;
        dispatch(editCameras([camera], {rotation: ROTATION_OPTIONS[next]}));
    }
};

/** When all of them are in real-time processing already, it takes them out. */
export const toggleRealtime = (cameras: Camera[]): AppThunk => dispatch => {
    const areIn = cameras.every(({realtimeEnabled}) => realtimeEnabled);
    for (const {id, realtimeEnabled} of cameras) if (realtimeEnabled === areIn) dispatch(cameraRealtimeToggled(id));
};
