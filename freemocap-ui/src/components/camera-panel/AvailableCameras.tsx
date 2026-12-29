import {useTranslation} from 'react-i18next';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import type {CameraGroup} from '@/store/slices/cameras/camera-group';
import {selectFilterVirtualCameras} from '@/store/slices/cameras/cameras-selectors';
import {detectCameras} from '@/store/slices/cameras/cameras-thunks';
import {connectChosenCameras} from '@/store/slices/realtime';
import {CameraRow} from './CameraRow';
import {FramerateSelect} from './ImageControls';
import {count, Fact, SectionTitle} from './panel-parts';

export function AvailableCameras({group}: {group: CameraGroup}) {
    const dispatch = useAppDispatch();
    const {t} = useTranslation();
    const {members, rest, isConnecting, isRecording} = group;
    const isOpen = useAppSelector(state => state.cameraPanel.view.availableOpen);
    const filterVirtual = useAppSelector(selectFilterVirtualCameras);
    const hasGroup = members.length > 0;
    const checked = rest.filter(({selected}) => selected);
    return <section className="camera-available" aria-label="Available cameras">
        <header>
            <SectionTitle part="availableOpen">Available cameras</SectionTitle>
            {!isOpen && <Fact text={String(rest.length)} hint="Cameras that are not in the group"/>}
            {!hasGroup && checked.length > 0 && <FramerateSelect cameras={checked}/>}
            <span className="camera-actions">
                <button type="button" className="camera-plain-action" title={isRecording ? 'Stop the recording first' : t('detectCameras')}
                    disabled={isRecording} onClick={() => dispatch(detectCameras({filterVirtual}))}>Detect</button>
                {!hasGroup && <button type="button" className="camera-plain-action" data-onboarding="camera:connect-camera" aria-busy={isConnecting}
                    title={rest.length === 0 ? t('connectCameras') : `Connect ${count(checked.length, 'camera')}`} disabled={rest.length > 0 && checked.length === 0}
                    onClick={() => { if (!isConnecting) void dispatch(connectChosenCameras()); }}>{isConnecting ? t('connecting') : t('connect')}</button>}
            </span>
        </header>
        {isOpen && rest.length > 0 && <ul>{rest.map(camera => <CameraRow key={camera.id} camera={camera} group={group} isMember={false}/>)}</ul>}
        {isOpen && rest.length === 0 && <p>{hasGroup ? 'None. All cameras are in the group.' : t('noCamerasDetected')}</p>}
        {isOpen && !hasGroup && checked.length > 0 && <p className="camera-legend"><i className="icon live-active-icon"/>used in real-time processing too</p>}
    </section>;
}
