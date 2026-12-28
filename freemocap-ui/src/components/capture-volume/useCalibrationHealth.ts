import {useCallback, useEffect, useMemo, useState} from 'react';
import {currentCameraIndices} from '@/components/camera-views/camera-colors';
import type {CalibrationCheck} from '@/services/server/transport/message-contract';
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

export interface CaptureVolume {
    health: CalibrationHealth;
    step: NextStep;
    /** Real-time processing runs. */
    isLive: boolean;
    connectedCount: number;
    calibration: LoadedCalibration | null;
    ageMs: number;
    check: CalibrationCheck | null;
    reprojectionErrorThresholdPx: number;
    /** Indices, lowest first, then a null for each camera that is gone. */
    calibratedCameras: (number | null)[];
    uncoveredCameras: number[];
}

/** What there is to say about the calibration in use, from the outside. */
export function useCaptureVolume(): CaptureVolume {
    const calibration = useAppSelector(selectLoadedCalibration);
    const isKnown = useAppSelector(state => state.calibration.mostRecentLoadAttempted && state.calibration.loadRequestId === null);
    const cameras = useAppSelector(selectCameras);
    const connected = useAppSelector(selectConnectedCameras);
    const isLive = useAppSelector(selectIsPipelineConnected);
    const layout = useAppSelector(state => state.cameraLayout);
    const now = useNow();
    return useMemo(() => {
        const live = isLive ? layout.cameras : [], check = isLive ? layout.calibrationCheck : null;
        const uncovered = calibration ? uncoveredCameras(calibration, connected, live) : [];
        const health = calibrationHealth({
            calibration,
            isKnown,
            connected,
            live,
            check,
            reprojectionErrorThresholdPx: layout.reprojectionErrorThresholdPx,
        });
        return {
            health, step: nextStep(connected.length, health), isLive, connectedCount: connected.length, calibration, check,
            reprojectionErrorThresholdPx: layout.reprojectionErrorThresholdPx,
            ageMs: calibration ? Math.max(0, now - calibratedAt(calibration)) : 0,
            calibratedCameras: calibration ? currentCameraIndices(calibration.cameras, live, cameras)
                .sort((a, b) => (a ?? Infinity) - (b ?? Infinity)) : [],
            uncoveredCameras: uncovered.map(({index}) => index).sort((a, b) => a - b),
        };
    }, [calibration, isKnown, cameras, connected, isLive, layout, now]);
}

export function useEnterCalibrationMode(): () => void {
    const dispatch = useAppDispatch();
    return useCallback(() => {
        dispatch(calibrationAutoLoadDismissed(null));
        void dispatch(openCalibrationMode());
    }, [dispatch]);
}
