import {useMemo} from 'react';
import {useSortedCameras} from '@/hooks/useSortedCameras';

/** A camera the way the whole view shows it: on its video, in the tables and in 3D. */
export interface CalibrationCamera {
    id: string;
    label: string;
    /** CSS color. */
    color: string;
}

/** From the eighth camera on they start over; the label still tells the cameras apart. */
const COLORS = ['var(--camera-1)', 'var(--camera-2)', 'var(--camera-3)', 'var(--camera-4)', 'var(--camera-5)', 'var(--camera-6)', 'var(--camera-7)'];

export function calibrationCameras(cameras: ReadonlyArray<{id: string; index: number | null}>): CalibrationCamera[] {
    return cameras.map(({id, index}, position) => ({
        id, label: String(index ?? position), color: COLORS[position % COLORS.length],
    }));
}

export function useCalibrationCameras(): CalibrationCamera[] {
    const cameras = useSortedCameras();
    return useMemo(() => calibrationCameras(cameras), [cameras]);
}
