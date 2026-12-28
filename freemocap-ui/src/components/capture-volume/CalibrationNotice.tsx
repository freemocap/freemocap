import {useState} from 'react';
import IconButton from '@/components/ui-components/IconButton';
import {useAppSelector} from '@/store/hooks';
import {selectCalibrationModeOpen} from '@/store/slices/calibration-mode';
import {calibratedAt, CalibrationHealth} from './calibration-health';
import {CameraMark, EnterCalibrationMode} from './capture-volume-parts';
import {useCaptureVolume, type CaptureVolume} from './useCalibrationHealth';

function Reason({health, uncoveredCameras, connectedCount}: CaptureVolume) {
    if (health === CalibrationHealth.None) return <span>No calibration</span>;
    return <span>{uncoveredCameras.length === connectedCount ? 'The cameras don’t match this calibration'
        : <>Not in this calibration: {uncoveredCameras.map(index => <CameraMark key={index} index={index} name/>)}</>}</span>;
}

/** Hard blockers over the 3D view while real-time runs (missing or unmatched calibration). Live reprojection error stays in the sidebar. */
export function CalibrationNotice() {
    const volume = useCaptureVolume();
    const isCalibrating = useAppSelector(selectCalibrationModeOpen);
    const [dismissed, setDismissed] = useState<Partial<Record<CalibrationHealth, string>>>({});
    const {health, isLive, calibration, connectedCount} = volume;
    // The same problem of another calibration is news again. Saving a ground plane does not make it another one.
    const subject = calibration ? `${calibration.path} ${calibratedAt(calibration)}` : 'none';
    const isNeeded = isLive && connectedCount > 1
        && (health === CalibrationHealth.None || health === CalibrationHealth.Unmatched);
    if (!isNeeded || isCalibrating || dismissed[health] === subject) return null;
    return <div className="capture-volume-notice" role="region" aria-label="Calibration">
        <div><Reason {...volume}/></div>
        <EnterCalibrationMode/>
        <IconButton icon="close-icon" ariaLabel="Dismiss" onClick={() => setDismissed({...dismissed, [health]: subject})}/>
    </div>;
}
