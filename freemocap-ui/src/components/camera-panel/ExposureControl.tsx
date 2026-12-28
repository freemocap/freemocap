import clsx from 'clsx';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import {commonValue, editCameras, isAutoExposed, stepExposure} from '@/store/slices/cameras/camera-edits';
import {recommendExposure} from '@/store/slices/cameras/cameras-thunks';
import {type Camera, EXPOSURE_MAX, EXPOSURE_MIN} from '@/store/slices/cameras/cameras-types';
import {useLockReason} from './useLockReason';
import './exposure-control.css';

const EXPOSURES = Array.from({length: EXPOSURE_MAX - EXPOSURE_MIN + 1}, (_, i) => EXPOSURE_MAX - i);
const label = (exposure: number) => String(exposure).replace('-', '−');

export function exposureTime(exposure: number): string {
    const ms = 1000 * 2 ** exposure;
    return `${ms.toFixed(ms < 10 ? 1 : 0)} ms`;
}

const Arrow = ({isRight}: {isRight: boolean}) => <svg width="6" height="10" viewBox="0 0 6 10" aria-hidden>
    <path d={isRight ? 'M1 1l4 4-4 4' : 'M5 1L1 5l4 4'}/>
</svg>;

interface ExposureProps {
    cameras: Camera[];
    /** For assistive technology and hints: "camera 2" or "all cameras". */
    who: string;
    /** Say Manual or Recommend, where there is room for the word. */
    hasWord?: boolean;
}

export function ExposureControl({cameras, who, hasWord = false}: ExposureProps) {
    const dispatch = useAppDispatch();
    const lock = useLockReason();
    const recommending = useAppSelector(state => state.cameras.recommending);
    const isAuto = commonValue(cameras, isAutoExposed);
    const exposure = commonValue(cameras, camera => camera.desiredConfig.exposure);
    const manual = cameras.filter(camera => !isAutoExposed(camera));
    // While the server tries one exposure after the other, the camera reports the one it is at.
    const tried = cameras.length === 1 && recommending.includes(cameras[0].id) ? cameras[0].actualConfig.exposure : undefined;
    const shown = tried ?? exposure;
    const setManual = () => dispatch(editCameras(cameras, {exposure_mode: 'MANUAL'}));
    const step = (by: 1 | -1, limit: number, name: string) => <button type="button" className="exposure-step"
        aria-label={`${name}, ${who}`} title={lock ?? name}
        disabled={lock !== undefined || manual.every(({desiredConfig}) => desiredConfig.exposure === limit)}
        onClick={() => dispatch(stepExposure(cameras, by))}><Arrow isRight={by > 0}/></button>;
    return <span role="group" aria-label={`Exposure of ${who}`} className={clsx('exposure-control', isAuto === true && 'is-auto',
        isAuto === false && 'is-manual', lock !== undefined && 'is-locked', tried !== undefined && 'is-trying')}>
        <button type="button" className="exposure-auto" aria-pressed={isAuto === true} disabled={lock !== undefined}
            title={lock ?? 'Auto: the camera adjusts its exposure itself'}
            onClick={() => dispatch(editCameras(cameras, {exposure_mode: 'AUTO'}))}>Auto</button>
        <span className="exposure-manual" title={isAuto ? lock ?? 'Manual: back to the exposure set here' : undefined}
            onClick={isAuto && lock === undefined ? setManual : undefined}>
            {hasWord && <button type="button" className="exposure-word" aria-pressed={isAuto === false} disabled={lock !== undefined}
                title={lock ?? 'Manual: the exposure stays where you set it'} onClick={setManual}>Manual</button>}
            {step(-1, EXPOSURE_MIN, 'Darker')}
            <span className="exposure-value" title={lock ?? (shown === undefined ? 'The cameras differ. Pick one exposure for all, or step them all'
                : `${exposureTime(shown)} for each image. Click to pick another`)}>
                {shown === undefined ? 'mixed' : label(shown)}
                <select aria-label={`Set exposure, ${who}`} disabled={lock !== undefined} value={exposure ?? ''}
                    onChange={event => dispatch(editCameras(cameras, {exposure: Number(event.target.value), exposure_mode: 'MANUAL'}))}>
                    {(exposure === undefined || !EXPOSURES.includes(exposure)) &&
                        <option value={exposure ?? ''} hidden>{exposure !== undefined && label(exposure)}</option>}
                    {EXPOSURES.map(value => <option key={value} value={value}>{label(value)}  ({exposureTime(value)})</option>)}
                </select>
            </span>
            {step(1, EXPOSURE_MAX, 'Brighter')}
        </span>
    </span>;
}

export function RecommendButton({cameras, who, hasWord = false}: ExposureProps) {
    const dispatch = useAppDispatch();
    const lock = useLockReason();
    const recommending = useAppSelector(state => state.cameras.recommending);
    const isBusy = cameras.every(({id}) => recommending.includes(id));
    return <button type="button" className={clsx('recommend-button', hasWord && 'has-word', isBusy && 'is-busy')}
        aria-label={`Recommend exposure for ${who}`} aria-busy={isBusy} disabled={lock !== undefined}
        title={lock ?? `Recommend: try every exposure for ${who} and keep the best, 5 s`}
        onClick={() => void dispatch(recommendExposure(cameras.map(({id}) => id)))}>
        <i className="icon recommendexposure-icon"/>{hasWord && 'Recommend'}
    </button>;
}
