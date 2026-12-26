import {cameraColor} from '@/components/camera-views/camera-colors';
import TooltipSurface from '@/components/ui-components/TooltipSurface';
import {CalibrationHealth, nudgeText} from './calibration-health';
import {useCalibrateCaptureVolume, type SuspectedCamera} from './useCalibrationHealth';
import './capture-volume.css';

export const isPoor = (health: CalibrationHealth): boolean =>
    [CalibrationHealth.Unmatched, CalibrationHealth.HighError, CalibrationHealth.Old].includes(health);

export function CalibrateButton({isNext = false}: {isNext?: boolean}) {
    const calibrate = useCalibrateCaptureVolume();
    return <button type="button" className={`capture-volume-calibrate ${isNext ? 'is-next' : ''}`} onClick={calibrate}>
        Calibrate Capture Volume
    </button>;
}

/** A camera by its number, beside the color of its image. One without a number is not there. */
export function CameraMark({index, name = false}: {index: number | null; name?: boolean}) {
    return <span className="capture-volume-camera" title={index === null ? 'Not connected' : undefined}>
        <i style={{background: cameraColor(index)}}/>{name ? `Camera ${index}` : index ?? '–'}
    </span>;
}

/** Hovering tells how to turn the camera back. A click keeps that open while someone is at the camera. */
export function BumpedOrMoved({suspect, children, side}: {suspect: SuspectedCamera; children: string; side: 'right' | 'bottom'}) {
    return <button type="button" className="capture-volume-suspect">
        {children}
        <TooltipSurface className={`capture-volume-nudge elevated-sharp pos-${side}`}>
            Nudge it {nudgeText(suspect)}, seen from behind the camera. Reprojection error after that: {suspect.reprojection_error_px.toFixed(1)}&nbsp;px.
        </TooltipSurface>
    </button>;
}
