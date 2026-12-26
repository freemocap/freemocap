import {useEffect, useState, type ReactNode} from 'react';
import {useLiveStore} from '@/hooks/useLiveStore';
import {useServer} from '@/services/server/server-context';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import type {RootState} from '@/store/root-state-types';
import {
    selectCalibrationConfig, selectCalibrationIsLoading, selectLoadedCalibration, startCalibrationRecording,
    stopCalibrationRecording,
} from '@/store/slices/calibration';
import {CalibrationAlignmentMethodSchema} from '@/store/slices/calibration/calibration-types';
import {
    CalibrationPhase, closeCalibrationMode, selectCalibrationJob, selectCalibrationPhase, selectFinishedCalibration,
} from '@/store/slices/calibration-mode';
import {CALIBRATION_STAGES, PHASE_LABELS, type PipelinePhase} from '@/store/slices/pipelines/pipelines-slice';
import {BoardSettings} from './BoardSettings';
import {useCalibrationCameras} from './calibration-cameras';
import {
    calibratedPairs, calibratedRows, capturedPairs, formatClock, liveRows, recordingRows,
} from './calibration-numbers';
import {CameraTable, PairTable} from './calibration-tables';
import './calibration-mode.css';

export function Row({label, children}: {label: string; children: ReactNode}) {
    return <div className="calibration-row"><span>{label}</span><span>{children}</span></div>;
}

function Board({squares_x, squares_y, square_length_mm, seen = true}: {
    squares_x: number; squares_y: number; square_length_mm: number; seen?: boolean;
}) {
    return <section>
        <h3>Charuco board</h3>
        <Row label="Squares">{seen ? `${squares_x} × ${squares_y}` : '–'}</Row>
        <Row label="Square length">{square_length_mm} mm</Row>
    </section>;
}

function GroundPlane({isSet, children}: {isSet: boolean; children?: ReactNode}) {
    return <section><h3>Ground plane</h3><Row label="Status">{isSet ? 'Set' : 'Not set'}</Row>{children}</section>;
}

/** The counts so far. During the calibration they stand still, as what it is made from. */
function CapturedGroundPlane({showsProgress}: {showsProgress: boolean}) {
    const {calibrationCapture} = useServer();
    const ground = useLiveStore(calibrationCapture)?.ground_plane;
    if (!ground) return null;
    const isSet = ground.longest_still_frames >= ground.needed_frames;
    return <GroundPlane isSet={isSet}>
        {showsProgress && <Row label="Board stationary">
            {isSet ? `${ground.longest_still_frames} frames` : `${ground.still_frames} / ${ground.needed_frames} frames`}
        </Row>}
    </GroundPlane>;
}

function RecordButton({label}: {label: string}) {
    const dispatch = useAppDispatch();
    const busy = useAppSelector(selectCalibrationIsLoading);
    return <button type="button" className="calibration-action" aria-busy={busy}
        onClick={() => { if (!busy) void dispatch(startCalibrationRecording()); }}>
        {label}
    </button>;
}

const selectIsTrackingLive = (state: RootState): boolean => state.realtime.isConnected || state.realtime.applyPending;

function Ready() {
    const {boardCheck} = useServer();
    const cameras = useCalibrationCameras();
    const calibration = useAppSelector(selectLoadedCalibration);
    const checks = useLiveStore(boardCheck);
    const isStarting = useAppSelector(selectIsTrackingLive) && Object.keys(checks).length === 0;
    useEffect(() => boardCheck.clearErrors(), [boardCheck, calibration]);
    return <>
        <div className="calibration-capture"><RecordButton label="Record Calibration"/></div>
        {cameras.length > 0 && <CameraTable title={calibration ? 'Current calibration' : 'Cameras'}
            rows={liveRows(cameras, checks, calibration !== null)} isStarting={isStarting}/>}
        <BoardSettings/>
    </>;
}

function Clock() {
    const startedAtMs = useAppSelector(state => state.connection.capture?.startedAtMs);
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 200);
        return () => clearInterval(timer);
    }, []);
    return <time>{formatClock(startedAtMs === undefined ? 0 : now - startedAtMs)}</time>;
}

function Recording() {
    const dispatch = useAppDispatch();
    const {calibrationCapture} = useServer();
    const cameras = useCalibrationCameras();
    const capture = useLiveStore(calibrationCapture);
    const busy = useAppSelector(selectCalibrationIsLoading);
    const isStarting = useAppSelector(selectIsTrackingLive) && capture === null;
    const wanted = useAppSelector(selectCalibrationConfig).minSharedViewsPerCamera;
    return <>
        <div className="calibration-capture">
            <div className="calibration-recording"><span>Recording</span><Clock/></div>
            <button type="button" className="calibration-action is-stop" aria-busy={busy}
                onClick={() => { if (!busy) void dispatch(stopCalibrationRecording()); }}>
                Stop Recording &amp; Calibrate
            </button>
        </div>
        <CapturedGroundPlane showsProgress/>
        <CameraTable title="Cameras" rows={recordingRows(cameras, capture)} isStarting={isStarting}/>
        {capture?.problem && <p className="calibration-problem" role="alert">{capture.problem}</p>}
        <PairTable cameras={cameras} pairs={capturedPairs(capture)} wanted={wanted}/>
        {capture && <Board {...capture.board}/>}
    </>;
}

export function Stages({phase}: {phase: PipelinePhase | undefined}) {
    const current = Math.max(0, phase === undefined ? 0 : CALIBRATION_STAGES.indexOf(phase));
    return <section className="calibration-stages">
        <h3>Calibrating</h3>
        {CALIBRATION_STAGES.map((stage, position) => <div key={stage} aria-current={position === current ? 'step' : undefined}>
            <Row label={PHASE_LABELS[stage]}>{position < current ? 'Done' : position === current ? 'Running' : ''}</Row>
        </div>)}
    </section>;
}

function Calibrating() {
    const {calibrationCapture} = useServer();
    const cameras = useCalibrationCameras();
    const capture = useLiveStore(calibrationCapture);
    const job = useAppSelector(selectCalibrationJob);
    const wanted = useAppSelector(selectCalibrationConfig).minSharedViewsPerCamera;
    return <>
        <Stages phase={job?.phase}/>
        <CapturedGroundPlane showsProgress={false}/>
        {capture && <PairTable cameras={cameras} pairs={capturedPairs(capture)} wanted={wanted}/>}
        {capture && <Board {...capture.board}/>}
    </>;
}

function Calibrated() {
    const dispatch = useAppDispatch();
    const cameras = useCalibrationCameras();
    const metadata = useAppSelector(selectFinishedCalibration)?.metadata;
    const {alignmentMethod, minSharedViewsPerCamera} = useAppSelector(selectCalibrationConfig);
    const aligns = alignmentMethod === CalibrationAlignmentMethodSchema.enum.charuco;
    return <>
        <div className="calibration-capture is-pair">
            <RecordButton label="Record Again"/>
            <button type="button" className="calibration-action is-done" onClick={() => dispatch(closeCalibrationMode())}>Done</button>
        </div>
        {metadata && <>
            {(aligns || metadata.aligned) && <GroundPlane isSet={metadata.aligned}/>}
            <CameraTable title="Cameras" rows={calibratedRows(cameras, metadata)}/>
            <PairTable cameras={cameras} pairs={calibratedPairs(metadata)} wanted={minSharedViewsPerCamera}/>
            <Board {...metadata.board}/>
        </>}
    </>;
}

const PANELS: Record<CalibrationPhase, () => ReactNode> = {
    [CalibrationPhase.Ready]: Ready,
    [CalibrationPhase.Recording]: Recording,
    [CalibrationPhase.Calibrating]: Calibrating,
    [CalibrationPhase.Calibrated]: Calibrated,
};

export function CalibrationSidebar() {
    const {boardCheck} = useServer();
    const Panel = PANELS[useAppSelector(selectCalibrationPhase)];
    useEffect(() => boardCheck.clear(), [boardCheck]);
    return <div className="calibration-sidebar br-2"><Panel/></div>;
}
