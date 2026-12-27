import {useState, type ReactNode} from 'react';
import {ageText, calibratedAt, CalibrationHealth, NextStep} from './calibration-health';
import {BumpedOrMoved, CalibrateButton, CameraMark, isPoor} from './capture-volume-parts';
import {useCaptureVolume} from './useCalibrationHealth';

const STATES: Record<CalibrationHealth, string> = {
    [CalibrationHealth.Unknown]: '',
    [CalibrationHealth.None]: 'Not calibrated',
    [CalibrationHealth.Unmatched]: 'Cameras don’t match',
    [CalibrationHealth.HighError]: 'High reprojection error',
    [CalibrationHealth.Good]: 'Calibrated',
};

const tone = (health: CalibrationHealth) => health === CalibrationHealth.Good ? 'is-good' : isPoor(health) ? 'is-poor' : 'is-none';

function Row({label, children, title, isPoor: poor = false}: {label: ReactNode; children: ReactNode; title?: string; isPoor?: boolean}) {
    return <div className={`capture-volume-row ${poor ? 'is-poor' : ''}`} title={title}><span>{label}</span><span>{children}</span></div>;
}

/** What there is to know about the calibration. While real-time runs, also how well it fits right now. */
export function CalibrationDetails() {
    const {health, calibration, ageMs, check, calibratedCameras, uncoveredCameras, suspects} = useCaptureVolume();
    if (!calibration) return null;
    const isHigh = health === CalibrationHealth.HighError;
    return <div>
        <Row label="Age" title={`${new Date(calibratedAt(calibration)).toLocaleString()}\n${calibration.path}`}>{ageText(ageMs)}</Row>
        <Row label="Cameras">{calibratedCameras.map((index, i) => <CameraMark key={i} index={index}/>)}</Row>
        {health === CalibrationHealth.Unmatched && <Row label="Not calibrated" isPoor>
            {uncoveredCameras.map(index => <CameraMark key={index} index={index}/>)}
        </Row>}
        <Row label="Reprojection error">{calibration.metadata.reprojection_error_px.toFixed(1)} px</Row>
        {check && <Row label="Live reprojection error" isPoor={isHigh}
            title="On the person or board being tracked. The points of a person are never as exact as the corners of a board.">
            {check.reprojection_error_px.toFixed(1)} px
        </Row>}
        {isHigh && suspects.map(suspect => <Row key={suspect.camera_id} label={<CameraMark index={suspect.index} name/>} isPoor>
            <BumpedOrMoved suspect={suspect} side="right">Bumped or moved?</BumpedOrMoved>
        </Row>)}
        {isHigh && suspects.length === 0 && <Row label="Cameras" isPoor>Bumped or moved?</Row>}
    </div>;
}

/** The capture volume section of the sidebar while streaming: whether there is a calibration, which opens its details, and
 *  the button that makes one. What else can be done with calibrations comes in from the calibration module. */
export function CaptureVolumePanel({problem, help, menu, board, advanced}: {
    problem: ReactNode; help: ReactNode; menu: ReactNode; board: ReactNode; advanced: ReactNode;
}) {
    const {health, step, calibration} = useCaptureVolume();
    const [isOpen, setIsOpen] = useState(false);
    const status = `capture-volume-status ${tone(health)}`;
    return <section className="capture-volume" data-onboarding="calibration:what-is-calibration">
        {problem}
        <header>
            <h3>Capture volume</h3>
            {help}
            {calibration ? <button type="button" className={status} aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>{STATES[health]}</button>
                : STATES[health] && <strong className={status}>{STATES[health]}</strong>}
        </header>
        {isOpen && <CalibrationDetails/>}
        <CalibrateButton isNext={step === NextStep.Calibrate}/>
        <div className="capture-volume-more">{menu}{board}</div>
        {advanced}
    </section>;
}
