import {useEffect, useState} from 'react';
import IconButton from '@/components/ui-components/IconButton';
import {useAppSelector} from '@/store/hooks';
import {selectCalibrationModeOpen} from '@/store/slices/calibration-mode';
import {calibratedAt, CalibrationHealth} from './calibration-health';
import {BumpedOrMoved, CameraMark, EnterCalibrationMode, isPoor} from './capture-volume-parts';
import {useCaptureVolume, type CaptureVolume} from './useCalibrationHealth';

function Reason({health, check, uncoveredCameras, suspects, connectedCount}: CaptureVolume) {
    if (health === CalibrationHealth.None) return <span>No calibration</span>;
    if (health === CalibrationHealth.Unmatched) return <span>{uncoveredCameras.length === connectedCount ? 'The cameras don’t match this calibration'
        : <>Not in this calibration: {uncoveredCameras.map(index => <CameraMark key={index} index={index} name/>)}</>}</span>;
    return <>
        <span>Reprojection error is high: {check?.reprojection_error_px.toFixed(1)} px</span>
        {suspects.map(suspect => <span key={suspect.camera_id}><CameraMark index={suspect.index} name/><BumpedOrMoved suspect={suspect} side="bottom">bumped or moved?</BumpedOrMoved></span>)}
        {suspects.length === 0 && <span>Cameras bumped or moved?</span>}
    </>;
}

/** Why real-time processing cannot reconstruct, over the 3D view. The view itself stays as it is. */
export function CalibrationNotice() {
    const volume = useCaptureVolume();
    const isCalibrating = useAppSelector(selectCalibrationModeOpen);
    const [dismissed, setDismissed] = useState<Partial<Record<CalibrationHealth, string>>>({});
    const {health, isLive, calibration, connectedCount} = volume;
    // The same problem of another calibration is news again. Saving a ground plane does not make it another one.
    const subject = calibration ? `${calibration.path} ${calibratedAt(calibration)}` : 'none';
    useEffect(() => {
        // So is a high error that was gone: a camera has been bumped again.
        if (health !== CalibrationHealth.HighError) setDismissed(earlier => ({...earlier, [CalibrationHealth.HighError]: undefined}));
    }, [health]);
    const isNeeded = isLive && connectedCount > 1 && (isPoor(health) || health === CalibrationHealth.None);
    if (!isNeeded || isCalibrating || dismissed[health] === subject) return null;
    return <div className="capture-volume-notice" role="region" aria-label="Calibration">
        <div><Reason {...volume}/></div>
        <EnterCalibrationMode/>
        <IconButton icon="close-icon" ariaLabel="Dismiss" onClick={() => setDismissed({...dismissed, [health]: subject})}/>
    </div>;
}
