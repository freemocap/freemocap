import type {ReactNode} from 'react';
import {ageText, calibratedAt, CalibrationHealth, NextStep} from './calibration-health';
import {BumpedOrMoved, CalibrateButton, CameraMark, isPoor} from './capture-volume-parts';
import {useCaptureVolume} from './useCalibrationHealth';

const STATES: Record<CalibrationHealth, string> = {
    [CalibrationHealth.Unknown]: '',
    [CalibrationHealth.None]: 'Not calibrated',
    [CalibrationHealth.Unmatched]: 'Cameras don’t match',
    [CalibrationHealth.HighError]: 'High reprojection error',
    [CalibrationHealth.Old]: 'Old calibration',
    [CalibrationHealth.Good]: 'Calibrated',
};

const tone = (health: CalibrationHealth) => health === CalibrationHealth.Good ? 'is-good' : isPoor(health) ? 'is-poor' : 'is-none';

function Row({label, children, title, isPoor: poor = false}: {label: ReactNode; children: ReactNode; title?: string; isPoor?: boolean}) {
    return <div className={`capture-volume-row ${poor ? 'is-poor' : ''}`} title={title}><span>{label}</span><span>{children}</span></div>;
}

function Facts() {
    const {health, calibration, ageMs, check, calibratedCameras, uncoveredCameras, suspects} = useCaptureVolume();
    if (!calibration) return null;
    const isHigh = health === CalibrationHealth.HighError;
    return <div className="capture-volume-facts">
        <Row label="Age" isPoor={health === CalibrationHealth.Old}
            title={`${new Date(calibratedAt(calibration)).toLocaleString()}\n${calibration.path}`}>{ageText(ageMs)}</Row>
        <Row label="Cameras">{calibratedCameras.map((index, i) => <CameraMark key={i} index={index}/>)}</Row>
        {health === CalibrationHealth.Unmatched && <Row label="Not calibrated" isPoor>
            {uncoveredCameras.map(index => <CameraMark key={index} index={index}/>)}
        </Row>}
        <Row label="Reprojection error" isPoor={isHigh}>
            {(check ?? calibration.metadata).reprojection_error_px.toFixed(1)} px{!check && <small> when calibrated</small>}
        </Row>
        {isHigh && suspects.map(suspect => <Row key={suspect.camera_id} label={<CameraMark index={suspect.index} name/>} isPoor>
            <BumpedOrMoved suspect={suspect} side="right">Bumped or moved?</BumpedOrMoved>
        </Row>)}
        {isHigh && suspects.length === 0 && <Row label="Cameras" isPoor>Bumped or moved?</Row>}
    </div>;
}

/** The capture volume section of the sidebar while streaming: whether there is a calibration, whether it still fits, and
 *  the button that makes one. What else can be done with calibrations comes in from the calibration module. */
export function CaptureVolumePanel({problem, help, menu, board, advanced}: {
    problem: ReactNode; help: ReactNode; menu: ReactNode; board: ReactNode; advanced: ReactNode;
}) {
    const {health, step} = useCaptureVolume();
    return <section className="capture-volume" data-onboarding="calibration:what-is-calibration">
        {problem}
        <header>
            <h3>Capture volume</h3>
            {help}
            {STATES[health] && <strong className={tone(health)}>{STATES[health]}</strong>}
        </header>
        <Facts/>
        <CalibrateButton isNext={step === NextStep.Calibrate}/>
        <div className="capture-volume-more">{menu}{board}</div>
        {advanced}
    </section>;
}
