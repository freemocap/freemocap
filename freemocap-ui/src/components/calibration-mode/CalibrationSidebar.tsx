import {useEffect, useState, type ReactNode} from 'react';
import {useLiveStore} from '@/hooks/useLiveStore';
import {useServer} from '@/services/server/server-context';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import type {RootState} from '@/store/root-state-types';
import {
    selectCalibration, selectCalibrationConfig, selectCalibrationIsLoading, selectLoadedCalibration, startCalibrationRecording,
    stopCalibrationRecording,
} from '@/store/slices/calibration';
import {
    cancelCalibration, CalibrationPhase, closeCalibrationMode, selectCalibrationJob, selectCalibrationPhase,
    selectFinishedCalibration,
} from '@/store/slices/calibration-mode';
import {CalibrationHealth} from '@/components/capture-volume/calibration-health';
import {CalibrationSource} from '@/components/capture-volume/capture-volume-parts';
import {useCaptureVolume} from '@/components/capture-volume/useCalibrationHealth';
import {BoardSettings} from './BoardSettings';
import {useCalibrationCameras} from './calibration-cameras';
import {
    calibratedPairs, calibratedRows, capturedPairs, formatClock, liveRows, recordingRows,
} from './calibration-numbers';
import {CalibrationSteps} from './CalibrationSteps';
import {CameraTable, PairTable} from './calibration-tables';
import {AutomaticGroundPlane, GroundPlane, GroundPlaneOffset} from './GroundPlane';
import {LoadCalibration} from './LoadCalibration';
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

/** Set by the user, or found where the board lay still. During the calibration it stays as it was. */
function CapturedGroundPlane({isRecording}: {isRecording: boolean}) {
    const {calibrationCapture} = useServer();
    const ground = useLiveStore(calibrationCapture)?.ground_plane;
    const wasFound = ground !== undefined && ground.longest_still_frames >= ground.needed_frames;
    return <GroundPlane isSet={wasFound || ground?.set_by_user === true} isFixed={!isRecording}>
        {isRecording && ground && !ground.set_by_user && <Row label="Board stationary">
            {wasFound ? `${ground.longest_still_frames} frames` : `${ground.still_frames} / ${ground.needed_frames} frames`}
        </Row>}
    </GroundPlane>;
}

function RecordButton({label}: {label: string}) {
    const dispatch = useAppDispatch();
    const busy = useAppSelector(selectCalibrationIsLoading);
    return <button type="button" className="record-button is-next" aria-busy={busy}
        onClick={() => { if (!busy) void dispatch(startCalibrationRecording()); }}>
        {label}
    </button>;
}

const selectIsTrackingLive = (state: RootState): boolean => state.realtime.isConnected || state.realtime.applyPending;

function Ready() {
    const {boardCheck} = useServer();
    const cameras = useCalibrationCameras();
    const calibration = useAppSelector(selectLoadedCalibration);
    const {isGroundPlaneSet} = useAppSelector(selectCalibration);
    const isOfOtherCameras = useCaptureVolume().health === CalibrationHealth.Unmatched;
    const checks = useLiveStore(boardCheck);
    const isStarting = useAppSelector(selectIsTrackingLive) && Object.keys(checks).length === 0;
    useEffect(() => boardCheck.clearErrors(), [boardCheck, calibration]);
    return <>
        <div className="calibration-capture"><RecordButton label="Record Calibration"/></div>
        <CameraTable title={calibration ? 'Current calibration' : 'Cameras'} aside={<LoadCalibration/>}
            rows={liveRows(cameras, checks, calibration !== null)} isStarting={isStarting}>
            {calibration && <CalibrationSource calibration={calibration}/>}
            {isOfOtherCameras && <p className="calibration-note">The cameras don’t match this calibration.</p>}
        </CameraTable>
        <GroundPlane isSet={isGroundPlaneSet || (calibration?.metadata.aligned === true && !isOfOtherCameras)}>
            <AutomaticGroundPlane/>
            <GroundPlaneOffset/>
        </GroundPlane>
        <BoardSettings/>
    </>;
}

function Clock({since}: {since: number | undefined}) {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 200);
        return () => clearInterval(timer);
    }, []);
    return <time>{formatClock(since === undefined ? 0 : now - since)}</time>;
}

function Recording() {
    const dispatch = useAppDispatch();
    const {calibrationCapture} = useServer();
    const cameras = useCalibrationCameras();
    const capture = useLiveStore(calibrationCapture);
    const startedAtMs = useAppSelector(state => state.connection.capture?.startedAtMs);
    const busy = useAppSelector(selectCalibrationIsLoading);
    const isStarting = useAppSelector(selectIsTrackingLive) && capture === null;
    const wanted = useAppSelector(selectCalibrationConfig).minSharedViewsPerCamera;
    return <>
        <div className="calibration-capture">
            <div className="calibration-recording"><span>Recording</span><Clock since={startedAtMs}/></div>
            <button type="button" className="record-button is-recording" aria-busy={busy}
                onClick={() => { if (!busy) void dispatch(stopCalibrationRecording()); }}>
                Stop Recording &amp; Calibrate
            </button>
        </div>
        <CapturedGroundPlane isRecording/>
        <CameraTable title="Cameras" rows={recordingRows(cameras, capture)} isStarting={isStarting}/>
        {capture?.problem && <p className="calibration-problem" role="alert">{capture.problem}</p>}
        <PairTable cameras={cameras} pairs={capturedPairs(capture)} wanted={wanted}/>
        {capture && <Board {...capture.board}/>}
    </>;
}

function Calibrating() {
    const dispatch = useAppDispatch();
    const {calibrationCapture} = useServer();
    const cameras = useCalibrationCameras();
    const capture = useLiveStore(calibrationCapture);
    const job = useAppSelector(selectCalibrationJob);
    const wanted = useAppSelector(selectCalibrationConfig).minSharedViewsPerCamera;
    return <>
        <div className="calibration-capture">
            <div className="calibration-recording is-calibrating"><span>Calibrating</span><Clock since={job?.startedAtMs}/></div>
            <div className="calibration-ways-out">
                <button type="button" className="calibration-action is-done" onClick={() => dispatch(closeCalibrationMode())}>Close</button>
                <button type="button" className="calibration-action" onClick={() => dispatch(cancelCalibration())}>Cancel Calibration</button>
            </div>
            <p>You can close this view. The calibration keeps running in the background.</p>
        </div>
        <CalibrationSteps operations={job?.operations} cameras={cameras}/>
        <CapturedGroundPlane isRecording={false}/>
        {capture && <PairTable cameras={cameras} pairs={capturedPairs(capture)} wanted={wanted}/>}
        {capture && <Board {...capture.board}/>}
    </>;
}

function Calibrated() {
    const dispatch = useAppDispatch();
    const cameras = useCalibrationCameras();
    const metadata = useAppSelector(selectFinishedCalibration)?.metadata;
    const {minSharedViewsPerCamera} = useAppSelector(selectCalibrationConfig);
    return <>
        <div className="calibration-capture is-pair">
            <RecordButton label="Record Again"/>
            <button type="button" className="calibration-action is-done" onClick={() => dispatch(closeCalibrationMode())}>Done</button>
        </div>
        {metadata && <>
            <GroundPlane isSet={metadata.aligned}><GroundPlaneOffset/></GroundPlane>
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
