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
    /** Indices, lowest first. */
    calibratedCameras: number[];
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
        const indexOf = new Map(cameras.map(({id, index}) => [id, index]));
        const indices = (ids: string[]) => ids.map(id => indexOf.get(id) ?? 0).sort((a, b) => a - b);
        const health = calibrationHealth({calibration, isKnown, connected, live, check, now});
        return {
            health, step: nextStep(connected.length, health), connectedCount: connected.length, calibration, check,
            ageMs: calibration ? Math.max(0, now - calibratedAt(calibration)) : 0,
            calibratedCameras: calibration ? currentCameraIndices(calibration.cameras, live, cameras).sort((a, b) => a - b) : [],
            uncoveredCameras: calibration ? indices(uncoveredCameras(calibration, connected, live)) : [],
            suspects: (check?.nudges ?? []).map(nudge => ({...nudge, index: indexOf.get(nudge.camera_id) ?? 0})),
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
