import {useCallback, useEffect, useMemo, useState} from 'react';
import {currentCameraIndices} from '@/components/camera-views/camera-colors';
import type {CalibrationCheck, CameraNudge} from '@/services/server/transport/message-contract';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import {calibrationAutoLoadDismissed, selectLoadedCalibration} from '@/store/slices/calibration/calibration-slice';
import type {LoadedCalibration} from '@/store/slices/calibration/calibration-types';
import {openCalibrationMode} from '@/store/slices/calibration-mode';
import {selectCameras, selectConnectedCameras} from '@/store/slices/cameras/cameras-selectors';
import {selectIsPipelineConnected} from '@/store/slices/realtime';
import {calibratedAt, calibrationHealth, nextStep, uncoveredCameras, type CalibrationHealth, type NextStep} from './calibration-health';

const MINUTE = 60_000;

function useNow(): number {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), MINUTE / 2);
        return () => clearInterval(timer);
    }, []);
    return now;
}

export interface SuspectedCamera extends CameraNudge {
    index: number;
}

export interface CaptureVolume {
    health: CalibrationHealth;
    step: NextStep;
    connectedCount: number;
    calibration: LoadedCalibration | null;
    ageMs: number;
    check: CalibrationCheck | null;
    /** Indices, lowest first, then a null for each camera that is gone. */
    calibratedCameras: (number | null)[];
    uncoveredCameras: number[];
    /** Any of them may be the one that no longer stands as calibrated. */
    suspects: SuspectedCamera[];
}

/** What there is to say about the calibration in use, from the outside. */
export function useCaptureVolume(): CaptureVolume {
    const calibration = useAppSelector(selectLoadedCalibration);
    const isKnown = useAppSelector(state => state.calibration.mostRecentLoadAttempted && state.calibration.loadRequestId === null);
    const cameras = useAppSelector(selectCameras);
    const connectedCameras = useAppSelector(selectConnectedCameras);
    const isLive = useAppSelector(selectIsPipelineConnected);
    const layout = useAppSelector(state => state.cameraLayout);
    const now = useNow();
    return useMemo(() => {
        const live = isLive ? layout.cameras : [], check = isLive ? layout.calibrationCheck : null;
        const connected = connectedCameras.map(({id}) => id);
        const uncovered = calibration ? uncoveredCameras(calibration, connected, live) : [];
        const health = calibrationHealth({calibration, isKnown, connected, live, check, now});
        return {
            health, step: nextStep(connected.length, health), connectedCount: connected.length, calibration, check,
            ageMs: calibration ? Math.max(0, now - calibratedAt(calibration)) : 0,
            calibratedCameras: calibration ? currentCameraIndices(calibration.cameras, live, cameras)
                .sort((a, b) => (a ?? Infinity) - (b ?? Infinity)) : [],
            uncoveredCameras: connectedCameras.filter(({id}) => uncovered.includes(id)).map(({index}) => index).sort((a, b) => a - b),
            suspects: (check?.nudges ?? []).flatMap(nudge =>
                connectedCameras.filter(({id}) => id === nudge.camera_id).map(({index}) => ({...nudge, index}))),
        };
    }, [calibration, isKnown, cameras, connectedCameras, isLive, layout, now]);
}

export function useCalibrateCaptureVolume(): () => void {
    const dispatch = useAppDispatch();
    return useCallback(() => {
        dispatch(calibrationAutoLoadDismissed(null));
        void dispatch(openCalibrationMode());
    }, [dispatch]);
}
