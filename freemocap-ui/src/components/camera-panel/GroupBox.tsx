import clsx from 'clsx';
import {useTranslation} from 'react-i18next';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import type {CameraGroup} from '@/store/slices/cameras/camera-group';
import {selectIsPaused} from '@/store/slices/cameras/cameras-selectors';
import {closeCameras, pauseUnpauseCameras} from '@/store/slices/cameras/cameras-thunks';
import {updateCameraGroup} from '@/store/slices/realtime';
import {CameraRow} from './CameraRow';
import {framerateLabel, resolutionLabel} from './capture-mode-labels';
import {ExposureControl, RecommendButton} from './ExposureControl';
import {FramerateSelect} from './ImageControls';
import {count, Fact, IconAction, SectionTitle} from './panel-parts';
import {useLockReason} from './useLockReason';

/** The frame rate and the exposure stand beside it in their own controls. */
function Summary({members}: {members: CameraGroup['members']}) {
    const resolutions = [...new Set(members.map(({actualConfig}) => resolutionLabel(actualConfig.resolution)))];
    const inRealtime = members.filter(({realtimeEnabled}) => realtimeEnabled).length;
    return <span className="camera-group-summary">
        <Fact text={count(members.length, 'camera')} hint="Cameras in the group"/>
        <Fact icon={inRealtime > 0 ? 'live-active-icon' : 'live-icon'} text={String(inRealtime)} hint={`${inRealtime} of ${members.length} chosen for real-time processing`}/>
        <Fact text={resolutions.length === 1 ? resolutions[0] : `${resolutions.length} resolutions`} hint={`Resolution: ${resolutions.join(', ')}`}/>
    </span>;
}

/** Null when nothing waits for "Update group". */
function waitingText({members, added, removed, resized, misfits, needsRestart, isUnsent}: CameraGroup): {text: string; isPossible: boolean} | null {
    if (removed.length === members.length && added.length === 0) return {text: 'No camera is checked.', isPossible: false};
    if (misfits.length > 0) return {isPossible: false, text: misfits.map(({index, desiredConfig}) =>
        `Camera ${index} has no ${framerateLabel(members[0].desiredConfig.framerate)} at ${resolutionLabel(desiredConfig.resolution)}.`).join(' ')};
    if (needsRestart) return {isPossible: true, text: `${[
        added.length > 0 && `${count(added.length, 'camera')} to add`,
        removed.length > 0 && `${count(removed.length, 'camera')} to remove`,
        resized.length > 0 && count(resized.length, 'new resolution'),
    ].filter(Boolean).join(', ')}. The cameras restart.`};
    return isUnsent ? {text: 'Changed settings are not sent yet.', isPossible: true} : null;
}

export function GroupBox({group}: {group: CameraGroup}) {
    const dispatch = useAppDispatch();
    const {t} = useTranslation();
    const lock = useLockReason();
    const {members, isRecording, isRestarting, isClosing} = group;
    const isPaused = useAppSelector(selectIsPaused);
    const isOpen = useAppSelector(state => state.cameraPanel.view.groupOpen);
    const groupId = useAppSelector(state => state.cameras.groupId);
    const cannotStop = isRecording || isRestarting || isClosing;
    const waiting = waitingText(group);
    return <section className="camera-group" aria-label="Camera group">
        <header data-onboarding="camera:connect-camera">
            <div className="camera-group-line">
                <SectionTitle part="groupOpen">Camera group</SectionTitle>
                <span className="camera-group-id" title="ID of the group">{groupId}</span>
                {isPaused && <span className="camera-group-paused">Paused</span>}
                <FramerateSelect cameras={members}/>
                <span className="camera-actions">
                    <IconAction icon={isPaused ? 'play-icon' : 'pause-icon'} label={isPaused ? t('resumeStreaming') : t('pauseStreaming')}
                        title={cannotStop ? lock : undefined} disabled={cannotStop} onClick={() => dispatch(pauseUnpauseCameras())}/>
                    <IconAction icon={isClosing ? 'loader-icon' : 'stopstreaming-icon'} label={t('closeAllCameras')}
                        title={cannotStop ? lock : undefined} disabled={cannotStop} onClick={() => void dispatch(closeCameras())}/>
                </span>
            </div>
            <div className={clsx('camera-group-line', isOpen ? 'is-for-all' : 'is-summary')}>
                {isOpen ? <span className="camera-name">{t('exposure')}<span> for all</span></span> : <Summary members={members}/>}
                <RecommendButton cameras={members} who="all cameras" hasWord={isOpen}/>
                <ExposureControl cameras={members} who="all cameras" hasWord={isOpen}/>
            </div>
        </header>
        {isOpen && <ul>{members.map(camera => <CameraRow key={camera.id} camera={camera} group={group} isMember/>)}</ul>}
        {isRestarting ? <footer><span role="status">Restarting the cameras…</span></footer> : waiting && <footer>
            <span>{waiting.text}</span>
            <button type="button" className="camera-main-action" title={lock} disabled={lock !== undefined || !waiting.isPossible}
                onClick={() => void dispatch(updateCameraGroup())}>Update group</button>
        </footer>}
    </section>;
}
