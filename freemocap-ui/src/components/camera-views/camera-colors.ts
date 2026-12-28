import type {CalibratedCamera} from '@/services/server/transport/message-contract';

const COLORS = ['var(--camera-1)', 'var(--camera-2)', 'var(--camera-3)', 'var(--camera-4)', 'var(--camera-5)', 'var(--camera-6)', 'var(--camera-7)'];
/** For text on them: white or dark, whichever is easier to read there. */
const INKS = ['var(--camera-1-ink)', 'var(--camera-2-ink)', 'var(--camera-3-ink)', 'var(--camera-4-ink)', 'var(--camera-5-ink)', 'var(--camera-6-ink)', 'var(--camera-7-ink)'];

/** The color of a camera around its image, in 3D and in lists, as a color from color.css. It goes by the camera's index,
 *  so it stays when other cameras come and go. From the eighth on they start over; the number still tells them apart. */
export function cameraColor(index: number | null): string {
    return index === null ? 'var(--color-text-help)' : COLORS[index % COLORS.length];
}

export const cameraInk = (index: number): string => INKS[index % INKS.length];

interface IdentifiedCamera {
    id: string;
    index: number;
}

/** Whether live tracking will match these cameras to a calibration by index, as the server does when it does not know all
 *  of their IDs: every one of them or none, and none that is in the place of another one of them
 *  (`bind_calibration_to_live_cameras`). */
export function matchesByIndex(calibrated: readonly IdentifiedCamera[], cameras: readonly IdentifiedCamera[]): boolean {
    const isThere = (id: string) => cameras.some(camera => camera.id === id);
    return cameras.some(({id}) => !calibrated.some(camera => camera.id === id)) && cameras.every(({id, index}) => {
        const candidate = calibrated.find(camera => camera.index === index);
        return candidate !== undefined && (candidate.id === id || !isThere(candidate.id));
    });
}

/** The index each camera of a calibration goes by now: that of the live camera the server matched it to, otherwise of
 *  the camera with the same ID, which may be connected at another index than back then. One that is gone keeps the index
 *  it had, or has none when another camera goes by that now. */
export function currentCameraIndices(
    calibrated: readonly IdentifiedCamera[], live: readonly CalibratedCamera[], known: readonly IdentifiedCamera[],
): (number | null)[] {
    if (live.length === 0 && matchesByIndex(calibrated, known)) return calibrated.map(({index}) => index);
    const isTaken = (id: string, index: number, cameras: readonly IdentifiedCamera[]) =>
        cameras.some(camera => camera.id !== id && camera.index === index);
    return calibrated.map(({id, index}) => {
        const matched = live.find(({calibration_camera_id}) => calibration_camera_id === id);
        if (matched) return matched.index;
        const detected = known.find(camera => camera.id === id);
        const now = detected?.index ?? index;
        return isTaken(id, now, detected ? live : [...live, ...known]) ? null : now;
    });
}

/** A color from color.css as a worker, which has no style sheets, can use it. */
export function resolvedColor(color: string): string {
    const token = /^var\((--[\w-]+)\)$/.exec(color)?.[1];
    return token ? getComputedStyle(document.documentElement).getPropertyValue(token).trim() : color;
}
