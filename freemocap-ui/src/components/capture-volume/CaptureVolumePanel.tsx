import {useEffect, useState, type ReactNode} from 'react';
import {CalibrationHelp} from '@/components/calibration-mode/CalibrationHelp';
import {useCalibrationTomlLoader} from '@/components/viewport3d/hooks/useCalibrationTomlLoader';
import {useAppDispatch} from '@/store/hooks';
import {reprojectionErrorThresholdChanged} from '@/store/slices/camera-layout';
import {ageText, calibratedAt, CalibrationHealth, NextStep} from './calibration-health';
import {CalibrationSource, CameraMark, EnterCalibrationMode, isPoor} from './capture-volume-parts';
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

function ReprojectionErrorCutoffInput({threshold}: {threshold: number}) {
    const dispatch = useAppDispatch();
    const [draft, setDraft] = useState(String(threshold));
    useEffect(() => {
        setDraft(String(threshold));
    }, [threshold]);
    return <label className="capture-volume-threshold">
        <input
            type="number"
            aria-label="Reprojection error cutoff (px)"
            min={1}
            step={1}
            value={draft}
            onChange={event => {
                const raw = event.target.value;
                setDraft(raw);
                const next = Number(raw);
                if (raw.trim() !== '' && Number.isFinite(next) && next > 0) {
                    dispatch(reprojectionErrorThresholdChanged(next));
                }
            }}
            onBlur={() => setDraft(String(threshold))}
        />
        <span>px</span>
    </label>;
}

/** What there is to know about the calibration. While real-time runs, also how well it fits right now. */
export function CalibrationDetails() {
    const {health, calibration, ageMs, check, reprojectionErrorThresholdPx, calibratedCameras, uncoveredCameras} = useCaptureVolume();
    if (!calibration) return null;
    const isHigh = health === CalibrationHealth.HighError;
    return <div>
        <CalibrationSource calibration={calibration}/>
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
        <Row label="Error cutoff" title="Live reprojection error at or above this cutoff is flagged in the sidebar.">
            <ReprojectionErrorCutoffInput threshold={reprojectionErrorThresholdPx}/>
        </Row>
    </div>;
}

/** The capture volume section of the sidebar while streaming: how the calibration is, in a word. A click on it opens what
 *  there is to know, and the way into calibration mode. That stands there by itself as long as there is no calibration that
 *  fits. */
export function CaptureVolumePanel() {
    useCalibrationTomlLoader(true);
    const {health, step, calibration} = useCaptureVolume();
    const [isOpen, setIsOpen] = useState(false);
    const status = `capture-volume-status ${tone(health)}`;
    const isNeeded = isPoor(health) || health === CalibrationHealth.None;
    return <section className="capture-volume" data-onboarding="calibration:what-is-calibration">
        <header>
            <h3>Capture volume</h3>
            <CalibrationHelp/>
            {calibration ? <button type="button" className={status} aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>{STATES[health]}</button>
                : STATES[health] && <strong className={status}>{STATES[health]}</strong>}
        </header>
        {isOpen && <CalibrationDetails/>}
        {(isOpen || isNeeded) && <EnterCalibrationMode isNext={step === NextStep.Calibrate}/>}
    </section>;
}
