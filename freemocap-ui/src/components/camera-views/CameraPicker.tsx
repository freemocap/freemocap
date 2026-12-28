import {useMemo, useState, type CSSProperties} from 'react';
import {useTranslation} from 'react-i18next';
import Checkbox from '@/components/ui-components/Checkbox';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import type {RootState} from '@/store/root-state-types';
import {selectCalibrationModeOpen} from '@/store/slices/calibration-mode';
import {selectCameras, selectHasConnectedCameras} from '@/store/slices/cameras/cameras-selectors';
import {cameraSelectionToggled} from '@/store/slices/cameras/cameras-slice';
import {connectCameras} from '@/store/slices/cameras/cameras-thunks';
import type {Camera} from '@/store/slices/cameras/cameras-types';
import {connectCamerasForRealtime} from '@/store/slices/realtime';
import {cameraColor} from './camera-colors';
import './camera-picker.css';

const COLUMNS = 3;

/** Real-time processing opens the cameras by itself. And when they are open, their first images are still on the way. */
const selectIsConnecting = (state: RootState): boolean =>
    state.cameras.isConnecting || state.realtime.applyPending || selectHasConnectedCameras(state);

function Tile({camera}: {camera: Camera}) {
    const dispatch = useAppDispatch();
    return <label className="camera-picker-tile checkbox" style={{'--camera-color': cameraColor(camera.index)} as CSSProperties}>
        <input type="checkbox" checked={camera.selected} onChange={() => { dispatch(cameraSelectionToggled(camera.id)); }}/>
        <span>
            <strong>Camera {camera.index}</strong>
            <span>{camera.name}</span>
            {camera.deviceInfo.usbVersion && <span>{camera.deviceInfo.usbVersion}</span>}
        </span>
    </label>;
}

/** The camera view until there are images: every camera that was found, in the place its image will have, to check on or
 *  off as in the camera list, and the button that connects them. */
export function CameraPicker() {
    const dispatch = useAppDispatch();
    const {t} = useTranslation();
    const cameras = useAppSelector(selectCameras);
    const sorted = useMemo(() => [...cameras].sort((a, b) => a.index - b.index), [cameras]);
    const isConnecting = useAppSelector(selectIsConnecting);
    const isCalibrating = useAppSelector(selectCalibrationModeOpen);
    const [startsRealtime, setStartsRealtime] = useState(true);
    const connect = () => {
        if (isConnecting) return;
        if (startsRealtime && !isCalibrating) void dispatch(connectCamerasForRealtime());
        else void dispatch(connectCameras());
    };
    const shape = {'--columns': Math.min(sorted.length, COLUMNS), '--rows': Math.ceil(sorted.length / COLUMNS)} as CSSProperties;
    return <div className="camera-picker"><div>
        {sorted.length > 0
            ? <div className="camera-picker-tiles" style={shape}>{sorted.map(camera => <Tile key={camera.id} camera={camera}/>)}</div>
            : <p className="camera-picker-none">{t('noCamerasDetected')}</p>}
        <button type="button" className="camera-picker-connect" aria-busy={isConnecting} onClick={connect}>
            {isConnecting ? t('connecting') : t('connect')}
        </button>
        {!isCalibrating && <Checkbox className="camera-picker-realtime" label="Start Real-time processing" checked={startsRealtime}
            onChange={event => setStartsRealtime(event.target.checked)}/>}
    </div></div>;
}
