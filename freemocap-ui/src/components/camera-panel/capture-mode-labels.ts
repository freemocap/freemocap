import type {CameraConfig, CaptureMode} from '@/store/slices/cameras/cameras-types';

type Resolution = CameraConfig['resolution'];

// Offered when a camera reports no modes.
const PRESET_RESOLUTIONS: Resolution[] = [
    {width: 640, height: 480},
    {width: 1280, height: 720},
    {width: 1920, height: 1080},
];

export const resolutionLabel = ({width, height}: Resolution): string => `${width}×${height}`;
/** Cameras report 30 fps as 30.00003. */
export const framerateLabel = (framerate: number): string => framerate > 0 ? `${Math.round(framerate * 100) / 100} fps` : 'Camera default';

export function resolutionChoices(supportedModes: CaptureMode[]): Array<Resolution & {label: string}> {
    return (supportedModes.length > 0 ? supportedModes : PRESET_RESOLUTIONS)
        .map(({width, height}) => ({width, height, label: resolutionLabel({width, height})}));
}
