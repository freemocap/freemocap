import {cameraColor} from '@/components/camera-views/camera-colors';
import IconButton from '@/components/ui-components/IconButton';
import {splitParentAndName} from '@/store/slices/active-recording/active-recording-slice';
import type {LoadedCalibration} from '@/store/slices/calibration/calibration-types';
import {CalibrationHealth, recordingPathOf} from './calibration-health';
import {useEnterCalibrationMode} from './useCalibrationHealth';
import {useRecording} from './useRecording';
import './capture-volume.css';

export const isPoor = (health: CalibrationHealth): boolean =>
    [CalibrationHealth.Unmatched, CalibrationHealth.HighError].includes(health);

export function EnterCalibrationMode({isNext = false}: {isNext?: boolean}) {
    const enter = useEnterCalibrationMode();
    return <button type="button" className={`capture-volume-enter ${isNext ? 'is-next' : ''}`} onClick={enter}>Enter Calibration Mode</button>;
}

/** Where a calibration comes from: the recording it was made from, with its folder and its videos one click away. */
export function CalibrationSource({calibration}: {calibration: LoadedCalibration}) {
    const recordingPath = recordingPathOf(calibration), file = splitParentAndName(calibration.path);
    const {openFolder, loadInPlayback} = useRecording(recordingPath ?? file?.baseDirectory ?? null);
    return <div className="calibration-source">
        <span>{recordingPath ? 'Recording' : 'File'}</span>
        <span title={recordingPath ?? calibration.path}>{(recordingPath ?? calibration.path).split(/[\\/]/).at(-1)}</span>
        <IconButton icon="subfolder-icon" ariaLabel="Open folder" tooltip tooltipText="Open folder" onClick={openFolder}/>
        {recordingPath && <IconButton icon="play-icon" ariaLabel="Load in playback" tooltip tooltipText="Load in playback"
            tooltipPosition="pos-left" onClick={loadInPlayback}/>}
    </div>;
}

/** A camera by its number, beside the color of its image. One without a number is not there. */
export function CameraMark({index, name = false}: {index: number | null; name?: boolean}) {
    return <span className="capture-volume-camera" title={index === null ? 'Not connected' : undefined}>
        <i style={{background: cameraColor(index)}}/>{name ? `Camera ${index}` : index ?? '–'}
    </span>;
}
