import clsx from 'clsx';
import {useAppDispatch} from '@/store/hooks';
import {commonValue, editCameras, rotateCameras} from '@/store/slices/cameras/camera-edits';
import {type Camera, ROTATION_DEGREE_LABELS, ROTATION_OPTIONS, type RotationValue} from '@/store/slices/cameras/cameras-types';
import {commonFramerates, framerateOptionsFor, hasMode, isSameFramerate, resolutionEdit} from '@/store/slices/cameras/capture-modes';
import {framerateLabel, resolutionChoices, resolutionLabel} from './capture-mode-labels';
import {useLockReason} from './useLockReason';

const Caret = () => <svg className="camera-caret" width="8" height="5" viewBox="0 0 8 5" aria-hidden><path d="M1 1l3 3 3-3"/></svg>;
const Turn = ({isLeft}: {isLeft: boolean}) => <svg width="14" height="14" viewBox="0 0 16 16" className={isLeft ? 'is-mirrored' : undefined} aria-hidden>
    <path d="M12.9 10.2A5.3 5.3 0 1 1 11.6 4.4L13.6 6.3M13.6 2.7V6.3H10"/>
</svg>;

interface CameraControlProps {
    camera: Camera;
    who: string;
}

/** The cameras restart for a new resolution, so in the group it waits for "Update group". */
export function ResolutionSelect({camera, who, isMember, isNew}: CameraControlProps & {isMember: boolean; isNew: boolean}) {
    const dispatch = useAppDispatch();
    const lock = useLockReason();
    const {desiredConfig, deviceInfo: {supportedModes = []}} = camera;
    const now = resolutionLabel(desiredConfig.resolution);
    const choices = resolutionChoices(supportedModes);
    return <span className={clsx('camera-pill is-control camera-resolution', isNew && 'is-new', lock !== undefined && 'is-locked')}
        title={lock ?? (isNew ? 'New resolution. It takes effect with Update group' : 'Resolution. Click to pick another')}>
        {now}<Caret/>
        <select aria-label={`Resolution of ${who}`} disabled={lock !== undefined} value={now} onChange={event => {
            const picked = choices.find(({label}) => label === event.target.value);
            if (picked) dispatch(editCameras([camera], resolutionEdit(camera, picked)));
        }}>
            {!choices.some(({label}) => label === now) && <option value={now} hidden>{now}</option>}
            {choices.map(({label, ...resolution}) => {
                const isPossible = !isMember || hasMode(camera, resolution, desiredConfig.framerate);
                return <option key={label} value={label} disabled={!isPossible}>
                    {label}{!isPossible && `  (only ${framerateOptionsFor(supportedModes, resolution).map(framerateLabel).join(', ')})`}
                </option>;
            })}
        </select>
    </span>;
}

export function RotationControl({camera, who}: CameraControlProps) {
    const dispatch = useAppDispatch();
    const lock = useLockReason();
    const {rotation} = camera.desiredConfig;
    const arrow = (quarters: 1 | -1, side: string) => <button type="button" className="camera-rotation-step"
        aria-label={`Rotate ${side}, ${who}`} title={lock ?? `Rotate the image 90° to the ${side}`} disabled={lock !== undefined}
        onClick={() => dispatch(rotateCameras([camera], quarters))}><Turn isLeft={quarters < 0}/></button>;
    return <span className={clsx('camera-pill camera-rotation', lock !== undefined && 'is-locked')} role="group" aria-label={`Rotation of ${who}`}>
        {arrow(-1, 'left')}
        <span className="camera-rotation-value" title={lock ?? 'Rotation. Click to pick another'}>
            {ROTATION_DEGREE_LABELS[rotation]}
            <select aria-label={`Set rotation, ${who}`} disabled={lock !== undefined} value={rotation}
                onChange={event => dispatch(editCameras([camera], {rotation: Number(event.target.value) as RotationValue}))}>
                {ROTATION_OPTIONS.map(value => <option key={value} value={value}>{ROTATION_DEGREE_LABELS[value]}</option>)}
            </select>
        </span>
        {arrow(1, 'right')}
    </span>;
}

/** One for all of these cameras: the server refuses a group whose cameras run at different rates. */
export function FramerateSelect({cameras}: {cameras: Camera[]}) {
    const dispatch = useAppDispatch();
    const lock = useLockReason();
    // Cameras report 30 fps as 30.00003.
    const running = commonValue(cameras, ({desiredConfig}) => Math.round(desiredConfig.framerate * 100) / 100);
    const offered = commonFramerates(cameras);
    const now = running === undefined ? undefined : offered.find(rate => isSameFramerate(rate, running)) ?? running;
    const rates = now === undefined || offered.includes(now) ? offered : [...offered, now];
    return <span className={clsx('camera-pill is-control', lock !== undefined && 'is-locked')}
        title={lock ?? 'Frame rate of the group. All its cameras run at the same one'}>
        {now === undefined ? 'mixed fps' : framerateLabel(now)}<Caret/>
        <select aria-label="Frame rate of the group" disabled={lock !== undefined} value={now ?? ''}
            onChange={event => dispatch(editCameras(cameras, {framerate: Number(event.target.value)}))}>
            {now === undefined && <option value="" hidden/>}
            {rates.map(rate => <option key={rate} value={rate}>{framerateLabel(rate)}</option>)}
        </select>
    </span>;
}
