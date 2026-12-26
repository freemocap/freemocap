import {useEffect, useRef} from 'react';
import {useCalibrationCameras, type CalibrationCamera} from '@/components/calibration-mode/calibration-cameras';
import {useLiveStore} from '@/hooks/useLiveStore';
import {useServer} from '@/services/server/server-context';
import type {CalibratedCamera, CalibrationCapture} from '@/services/server/transport/message-contract';
import {useAppSelector} from '@/store/hooks';
import {selectLoadedCalibration} from '@/store/slices/calibration/calibration-slice';
import type {CalibrationCameraData, LoadedCalibration} from '@/store/slices/calibration/calibration-types';
import {CalibrationPhase, selectCalibrationModeOpen, selectCalibrationPhase, selectFinishedCalibration} from '@/store/slices/calibration-mode';
import type {CameraBoardCheck} from '@/services/server/server-helpers/live-board-check';
import type {CalibrationView, CalibrationViewCamera} from '../helpers/calibration-view';

const NO_ESTIMATES = new Float32Array();

/** A color from color.css as the worker, which has no style sheets, can use it. */
function resolved(color: string): string {
    const token = /^var\((--[\w-]+)\)$/.exec(color)?.[1];
    return token ? getComputedStyle(document.documentElement).getPropertyValue(token).trim() : color;
}

/** The cameras whose place is known: while recording from the estimate, before from the calibration the live view
 *  uses, after from the finished one. While it is calibrated, the last estimate stays. */
export function calibrationView({phase, identities, live, livePath, capture, finished, isAligned, checks, held}: {
    phase: CalibrationPhase;
    identities: readonly CalibrationCamera[];
    live: readonly CalibratedCamera[];
    /** The calibration the live view uses. */
    livePath: string | null;
    capture: CalibrationCapture | null;
    finished: LoadedCalibration | null;
    /** It stands on a ground plane. */
    isAligned: boolean;
    checks: Readonly<Record<string, CameraBoardCheck>>;
    held: CalibrationView | null;
}): CalibrationView {
    const isRecording = phase === CalibrationPhase.Recording, isCalibrated = phase === CalibrationPhase.Calibrated;
    if (phase === CalibrationPhase.Calibrating || (isCalibrated && finished === null)) {
        return {onGroundPlane: held?.onGroundPlane ?? false, calibrationPath: held?.calibrationPath ?? null,
            cameras: (held?.cameras ?? []).map(camera => ({...camera, seesBoard: checks[camera.id]?.sees ?? false}))};
    }
    const sources: ReadonlyArray<CalibratedCamera | CalibrationCameraData> = isCalibrated
        ? finished?.cameras ?? []
        : live.filter(camera => (camera.match_kind === 'estimated') === isRecording);
    const cameras = identities.flatMap(({id, label, color}): CalibrationViewCamera[] => {
        const source = sources.find(camera => camera.id === id);
        if (!source?.intrinsics) return [];
        const [width, height] = source.image_size, {fx, fy} = source.intrinsics;
        const estimates = isRecording && capture?.cameras.find(camera => camera.id === id)?.position_estimates;
        return [{
            id, label, color: resolved(color), seesBoard: checks[id]?.sees ?? false,
            position: source.world_position, orientation: source.world_orientation,
            halfView: [width / (2 * fx), height / (2 * fy)],
            positionEstimates: estimates ? new Float32Array(estimates.slice().buffer) : NO_ESTIMATES,
        }];
    });
    const onGroundPlane = isRecording ? capture?.ground_plane?.applied : isCalibrated ? finished?.metadata.aligned : isAligned;
    const calibrationPath = isRecording ? null : isCalibrated ? finished?.path ?? null : livePath;
    return {cameras, onGroundPlane: onGroundPlane ?? false, calibrationPath};
}

/** Sends the cameras of the calibration view to the 3D worker. A component of its own, since they change all the time. */
export function CalibrationViewForwarder({target}: {target: Worker}) {
    const isOpen = useAppSelector(selectCalibrationModeOpen);
    return isOpen ? <OpenForwarder target={target}/> : null;
}

function OpenForwarder({target}: {target: Worker}) {
    const {calibrationCapture, boardCheck} = useServer();
    const phase = useAppSelector(selectCalibrationPhase);
    const identities = useCalibrationCameras();
    const live = useAppSelector(state => state.cameraLayout.cameras);
    const livePath = useAppSelector(state => selectLoadedCalibration(state)?.path ?? null);
    const finished = useAppSelector(selectFinishedCalibration);
    const isAligned = useAppSelector(state => selectLoadedCalibration(state)?.metadata.aligned
        || state.realtime.pipelineConfig.aggregator_config.reference_transform !== null);
    const capture = useLiveStore(calibrationCapture);
    const checks = useLiveStore(boardCheck);
    const held = useRef<CalibrationView | null>(null);
    useEffect(() => {
        held.current = calibrationView({phase, identities, live, livePath, capture, finished, isAligned, checks, held: held.current});
        target.postMessage({type: 'calibrationView', data: held.current});
    }, [target, phase, identities, live, livePath, capture, finished, isAligned, checks]);
    useEffect(() => () => target.postMessage({type: 'calibrationView', data: null}), [target]);
    return null;
}
