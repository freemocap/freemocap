import {useAppDispatch, useAppSelector} from '@/store/hooks';
import {
    anchorSegmentNameUpdated,
    anisotropicSegmentScalingUpdated,
    segmentScaleModeUpdated,
} from '@/store/slices/mocap/mocap-slice';
import SkeletonAnchorSetting from './skeleton-anchor-setting';
import SegmentScaleModeSetting from './segment-scale-mode-setting';

/** Person scale fitting: how segment lengths are grounded and how the skeleton is anchored. */
export default function ScaleFitSettings() {
    const dispatch = useAppDispatch();
    const anchor = useAppSelector(state => state.mocap.config.anchorSegmentName);
    const scaleMode = useAppSelector(state => state.mocap.config.segmentScaleMode);
    const anisotropic = useAppSelector(state => state.mocap.config.anisotropicSegmentScaling);
    return <>
        <SegmentScaleModeSetting
            value={scaleMode}
            onChange={value => dispatch(segmentScaleModeUpdated(value))}
            anisotropic={anisotropic}
            onAnisotropicChange={enabled => dispatch(anisotropicSegmentScalingUpdated(enabled))}
        />
        <SkeletonAnchorSetting value={anchor} onChange={value => dispatch(anchorSegmentNameUpdated(value))}/>
    </>;
}
