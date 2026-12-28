import {useLiveStore} from '@/hooks/useLiveStore';
import {useServer} from '@/services/server/server-context';
import {useAppSelector} from '@/store/hooks';
import {CalibrationPhase, selectCalibrationPhase} from '@/store/slices/calibration-mode';
import type {CalibrationCamera} from './calibration-cameras';
import './calibration-mode.css';

/** The number of a camera and of its shared views on its image. The frame around the image is dim while the camera does
 *  not see the board. */
export function CalibrationTile({camera}: {camera: CalibrationCamera}) {
    const {boardCheck, calibrationCapture} = useServer();
    const seesBoard = useLiveStore(boardCheck, checks => checks[camera.id]?.sees ?? false);
    const sharedViews = useLiveStore(calibrationCapture, capture => capture?.cameras.find(({id}) => id === camera.id)?.shared_views ?? null);
    const isRecording = useAppSelector(selectCalibrationPhase) === CalibrationPhase.Recording;
    return <div className={`calibration-tile ${seesBoard ? 'is-seen' : ''}`}>
        <span>Camera {camera.label}</span>
        {isRecording && sharedViews !== null && <span>{sharedViews}<small> shared views</small></span>}
    </div>;
}
