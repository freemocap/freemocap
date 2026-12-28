import {useEffect} from 'react';
import {cameraColor, currentCameraIndices, resolvedColor} from '@/components/camera-views/camera-colors';
import {useAppSelector} from '@/store';
import {selectCameras} from '@/store/slices/cameras/cameras-selectors';
import type {CalibrationCameraData, CalibrationScene, LoadedCalibration} from '@/store/slices/calibration/calibration-types';
import {useRecordingSelection} from '../RecordingSelectionContext';

const NO_CAMERAS: CalibrationCameraData[] = [];

interface ReferenceFrameTarget {
    postMessage(message: {type: 'calibrationScene'; data: CalibrationScene}): void;
}

export function useReferenceFrameForwarder(
    target: ReferenceFrameTarget, isLive: boolean, calibration: LoadedCalibration | null,
): void {
    const transform = useAppSelector(state => state.realtime.pipelineConfig.aggregator_config.reference_transform);
    const selection = useRecordingSelection();
    const cameras = !isLive && selection ? selection.cameras ?? NO_CAMERAS : calibration?.cameras;
    // As one string, so that a change of any other camera setting does not send the scene again.
    const indices = useAppSelector(state => JSON.stringify(currentCameraIndices(
        cameras ?? NO_CAMERAS, isLive ? state.cameraLayout.cameras : [], isLive ? selectCameras(state) : [])));
    useEffect(() => {
        const current: (number | null)[] = JSON.parse(indices);
        const shown = cameras?.map((camera, i) => ({...camera, index: current[i], color: resolvedColor(cameraColor(current[i]))}));
        target.postMessage({
            type: 'calibrationScene',
            data: {calibration: shown ? {cameras: shown} : null, referenceTransform: isLive ? transform?.matrix ?? null : null},
        });
    }, [target, isLive, transform, cameras, indices]);
}
