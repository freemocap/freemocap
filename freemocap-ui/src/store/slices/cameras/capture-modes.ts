import {Camera, CameraConfig, CaptureMode} from './cameras-types';

/** Cameras report 30 fps as 30.00003. The server tells rates apart by the same margin. */
export const isSameFramerate = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-4 * Math.max(Math.abs(a), Math.abs(b));

/** Detection rounds down: a capture card that is listed with 29 fps runs at 29.97. */
export const isListedAs = (listed: number, framerate: number): boolean => listed === Math.floor(framerate) || isSameFramerate(listed, framerate);

/** Frame rates the camera reports at `resolution`; empty when it does not report that resolution. */
export function framerateOptionsFor(modes: CaptureMode[], resolution: CameraConfig['resolution']): number[] {
    return modes.find(mode => mode.width === resolution.width && mode.height === resolution.height)?.framerates ?? [];
}

/**
 * The resolution and frame rate to request after choosing a new resolution. A frame rate the
 * new resolution does not offer becomes the closest offered rate (the lower of two equally
 * close rates, which needs less USB bandwidth). The camera default (-1) and cameras that
 * report no modes keep their frame rate.
 */
export function withResolution(
    config: CameraConfig,
    modes: CaptureMode[],
    width: number,
    height: number,
): Pick<CameraConfig, 'resolution' | 'framerate'> {
    const resolution = {width, height};
    const offered = framerateOptionsFor(modes, resolution);
    if (config.framerate <= 0 || offered.length === 0 || offered.includes(config.framerate)) {
        return {resolution, framerate: config.framerate};
    }
    const distance = (rate: number) => Math.abs(rate - config.framerate);
    const framerate = offered.reduce((best, rate) =>
        distance(rate) < distance(best) || (distance(rate) === distance(best) && rate < best) ? rate : best);
    return {resolution, framerate};
}

/** Whether the camera has this frame rate at this resolution. One that reports no modes is taken at its word. */
export function hasMode({deviceInfo}: Camera, resolution: CameraConfig['resolution'], framerate: number): boolean {
    const modes = deviceInfo.supportedModes ?? [];
    return modes.length === 0 || framerate <= 0 || framerateOptionsFor(modes, resolution).some(rate => isListedAs(rate, framerate));
}

/** What to change to give a camera this resolution, nothing where it does not have it. In a group it must have it at the frame rate of the group. */
export function resolutionEdit(camera: Camera, {width, height}: CameraConfig['resolution'], framerate = camera.desiredConfig.framerate): Partial<CameraConfig> {
    if (camera.connectionStatus === 'connected') return hasMode(camera, {width, height}, camera.desiredConfig.framerate) ? {resolution: {width, height}} : {};
    const modes = camera.deviceInfo.supportedModes ?? [];
    if (modes.length > 0 && framerateOptionsFor(modes, {width, height}).length === 0) return {};
    return withResolution({...camera.desiredConfig, framerate}, modes, width, height);
}

/** The frame rates that all of these cameras can run at now, and still can at a resolution that is waiting. */
export function commonFramerates(cameras: Camera[]): number[] {
    const reported = cameras.flatMap(({deviceInfo}) => (deviceInfo.supportedModes ?? []).flatMap(({framerates}) => framerates));
    return reported.sort((a, b) => a - b)
        .filter((rate, i, sorted) => i === 0 || !isSameFramerate(rate, sorted[i - 1]))
        .filter(rate => cameras.every(camera => hasMode(camera, camera.desiredConfig.resolution, rate)
            && (camera.connectionStatus !== 'connected' || hasMode(camera, camera.actualConfig.resolution, rate))));
}
