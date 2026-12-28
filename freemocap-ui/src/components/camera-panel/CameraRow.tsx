import clsx from 'clsx';
import Checkbox from '@/components/ui-components/Checkbox';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import type {CameraGroup} from '@/store/slices/cameras/camera-group';
import {cameraRealtimeToggled, cameraSelectionToggled, configCopiedToAll} from '@/store/slices/cameras/cameras-slice';
import type {Camera} from '@/store/slices/cameras/cameras-types';
import {framerateLabel} from './capture-mode-labels';
import {ExposureControl, RecommendButton} from './ExposureControl';
import {ResolutionSelect, RotationControl} from './ImageControls';
import {LightHistogram} from './LightHistogram';
import {CameraTag, Fact, IconAction} from './panel-parts';
import {useLockReason} from './useLockReason';

export function CameraRow({camera, group, isMember}: {camera: Camera; group: CameraGroup; isMember: boolean}) {
    const dispatch = useAppDispatch();
    const lock = useLockReason();
    const {details, histograms} = useAppSelector(state => state.cameraPanel.view);
    const isPicked = useAppSelector(state => isMember && state.cameraPanel.pickedIds.includes(camera.id));
    const {isRecording, members, rest, resized} = group;
    const {id, index, name, selected, realtimeEnabled, deviceInfo, desiredConfig} = camera;
    const who = `camera ${index}`;
    return <li className={clsx('camera-row', !isMember && 'is-idle', isPicked && 'is-picked')}>
        <div className="camera-row-line">
            <Checkbox label="" checked={selected} inputClassName={isMember ? 'streaming' : ''} ariaLabel={`Use ${who}`} disabled={isRecording}
                onChange={() => dispatch(cameraSelectionToggled(id))}/>
            {selected ? <button type="button" className="camera-realtime" aria-pressed={realtimeEnabled} aria-label={`Real-time processing of ${who}`}
                title={realtimeEnabled ? 'Used when real-time processing starts. Click to leave it out' : 'Left out when real-time processing starts. Click to use it'}
                onClick={() => dispatch(cameraRealtimeToggled(id))}><i className={`icon ${realtimeEnabled ? 'live-active-icon' : 'live-icon'}`}/></button> : <span/>}
            <CameraTag index={index}/>
            <span className="camera-name" title={name}>{name}</span>
            <Fact text={deviceInfo.usbVersion ?? 'USB ?'} hint="How the camera is connected"/>
            {isMember ? <RecommendButton cameras={[camera]} who={who}/> : <span/>}
            {(isMember || details) && <ExposureControl cameras={[camera]} who={who}/>}
        </div>
        <div className="camera-row-image">
            <ResolutionSelect camera={camera} who={who} isMember={isMember} isNew={resized.includes(camera)}/>
            <RotationControl camera={camera} who={who}/>
            {details && <>
                {!isMember && <Fact text={framerateLabel(desiredConfig.framerate)} hint="Its own frame rate. In the group it runs at the one of the group"/>}
                <Fact text={desiredConfig.capture_fourcc} hint="Video format the camera sends"/>
                <IconAction icon="copyover-icon" label={`Copy settings of ${who} to the others`} title={lock}
                    disabled={lock !== undefined || members.length + rest.length < 2} onClick={() => dispatch(configCopiedToAll(id))}/>
            </>}
            {isMember && histograms && <LightHistogram cameraId={id}/>}
        </div>
    </li>;
}
