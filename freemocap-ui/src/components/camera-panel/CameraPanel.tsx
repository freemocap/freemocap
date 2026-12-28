import {useEffect, useRef, type CSSProperties} from 'react';
import clsx from 'clsx';
import {useTranslation} from 'react-i18next';
import {useServer} from '@/services/server/server-context';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import {selectCameraGroup} from '@/store/slices/cameras/camera-group';
import {selectFilterVirtualCameras} from '@/store/slices/cameras/cameras-selectors';
import {cameraBackendSelected, savedSettingsCleared} from '@/store/slices/cameras/cameras-slice';
import {detectCameras} from '@/store/slices/cameras/cameras-thunks';
import type {CameraBackend} from '@/store/slices/cameras/cameras-types';
import {AvailableCameras} from './AvailableCameras';
import {GroupBox} from './GroupBox';
import {ViewSwitch} from './panel-parts';
import {useCameraKeys} from './useCameraKeys';
import {useLockReason} from './useLockReason';
import './camera-panel.css';

function Everything({hasGroup}: {hasGroup: boolean}) {
    const dispatch = useAppDispatch();
    const lock = useLockReason();
    const backend = useAppSelector(state => state.cameras.backend);
    const {details} = useAppSelector(state => state.cameraPanel.view);
    return <footer className="camera-everything">
        <label>Camera backend<select disabled={hasGroup || lock !== undefined} value={backend}
            title={hasGroup ? 'Close the cameras to choose another backend' : lock ?? 'Camera backend'}
            onChange={event => dispatch(cameraBackendSelected(event.target.value as CameraBackend))}>
            <option value="python">Python / OpenCV</option>
            <option value="rust">Rust / OpenPNP</option>
        </select></label>
        {details && <button type="button" className="camera-plain-action" title={lock ?? 'Reset all cameras to default settings'} disabled={lock !== undefined}
            onClick={() => dispatch(savedSettingsCleared())}>Reset settings</button>}
    </footer>;
}

export function CameraPanel() {
    const dispatch = useAppDispatch();
    const {t} = useTranslation();
    const {isConnected, setLightMeasured} = useServer();
    const group = useAppSelector(selectCameraGroup);
    const {details, histograms, groupOpen} = useAppSelector(state => state.cameraPanel.view);
    const filterVirtual = useAppSelector(selectFilterVirtualCameras);
    const panel = useRef<HTMLDivElement>(null);
    const {members, rest, isRestarting} = group;
    const cameras = [...members, ...rest], isEmpty = cameras.length === 0, hasGroup = members.length > 0;
    useCameraKeys(group, panel);
    useEffect(() => {
        if (isConnected && isEmpty) void dispatch(detectCameras({filterVirtual}));
    }, [isConnected, isEmpty, dispatch, filterVirtual]);
    const hasHistograms = histograms && groupOpen && hasGroup;
    useEffect(() => {
        if (!hasHistograms) return;
        setLightMeasured(true);
        return () => setLightMeasured(false);
    }, [hasHistograms, setLightMeasured]);
    // Room for the longest name, so that what stands behind it lines up over both lists.
    const nameWidth = `${Math.max(0, ...cameras.map(({name}) => name.length))}ch`;
    return <div ref={panel} data-onboarding="camera:camera-panel" className={clsx('camera-panel', isRestarting && 'is-restarting')}
        style={{'--name-width': nameWidth} as CSSProperties}>
        <header className="camera-panel-title">
            <h3>{t('cameras')}</h3>
            <span className="camera-actions">
                <ViewSwitch part="histograms" label="Histogram" hint="Show how bright each image is"/>
                <ViewSwitch part="details" label="Details" hint="Show everything that is rarely needed"/>
            </span>
        </header>
        {hasGroup && <GroupBox group={group}/>}
        <AvailableCameras group={group}/>
        {(details || !hasGroup) && <Everything hasGroup={hasGroup}/>}
    </div>;
}
