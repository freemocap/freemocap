import {useMemo} from 'react';
import {cameraColor} from '@/components/camera-views/camera-colors';
import {useSortedCameras} from '@/hooks/useSortedCameras';
import {useAppSelector} from '@/store/hooks';
import {selectSelectedCameras} from '@/store/slices/cameras/cameras-selectors';

/** A camera the way the whole view shows it: on its video, in the tables and in 3D. */
export interface CalibrationCamera {
    id: string;
    label: string;
    /** CSS color. */
    color: string;
}

export function calibrationCameras(cameras: ReadonlyArray<{id: string; index: number | null}>): CalibrationCamera[] {
    return cameras.map(({id, index}, position) => ({
        id, label: String(index ?? position), color: cameraColor(index ?? position),
    }));
}

/** The cameras on show, or the chosen ones while they are still being connected. */
export function useCalibrationCameras(): CalibrationCamera[] {
    const onShow = useSortedCameras();
    const chosen = useAppSelector(selectSelectedCameras);
    const isStarting = useAppSelector(state => state.realtime.applyPending);
    return useMemo(() => calibrationCameras(onShow.length === 0 && isStarting
        ? chosen.toSorted((a, b) => a.index - b.index) : onShow), [onShow, chosen, isStarting]);
}
