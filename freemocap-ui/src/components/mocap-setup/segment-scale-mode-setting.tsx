import SettingRow from '@/components/common/settings-layout/setting-row';
import SettingSelectInput from '@/components/common/settings-layout/setting-select-input';
import SettingToggleSwitch from '@/components/common/settings-layout/setting-toggle-switch';
import DependentRowGroup from '@/components/common/settings-layout/dependent-row-group';

export type SegmentScaleMode = 'bounded_symmetric' | 'proportional' | 'individual';

const OPTIONS: {value: SegmentScaleMode; label: string}[] = [
    {value: 'bounded_symmetric', label: 'Anthropometric prior (bounded)'},
    {value: 'proportional', label: 'Strict proportional (template)'},
    {value: 'individual', label: 'Individual (unconstrained)'},
];

const INFO = {
    title: 'Body segment scaling',
    text: <>
        <p>Controls how measured segment lengths are grounded against anthropometric body proportions.</p>
        <p><strong>Anthropometric prior (bounded)</strong> pools left/right limbs symmetrically and clamps each
            segment within ±15% of overall stature so foreshortening or occlusion cannot drift individual limbs.</p>
        <p><strong>Strict proportional</strong> scales every segment strictly from the anthropometric template ratios
            and one pooled stature.</p>
        <p><strong>Individual</strong> fits each segment independently with light shrinkage and no bounds.</p>
    </>,
};

const ANISOTROPIC_INFO = {
    title: '3-axis (XYZ) multi-axis segment scaling',
    text: <>
        <p>Fits width, depth, and height (X, Y, Z) independently from measured 3D landmarks for multi-axis segments
            such as the torso, pelvis, and skull, bounded to preserve anatomical volume and aspect ratio.</p>
        <p>1D limb segments (arms, legs, fingers) always scale isotropically so bones never stretch into skinny sticks.</p>
    </>,
};

export default function SegmentScaleModeSetting({
    value,
    onChange,
    anisotropic,
    onAnisotropicChange,
    inactive,
}: {
    value: SegmentScaleMode;
    onChange: (value: SegmentScaleMode) => void;
    anisotropic?: boolean;
    onAnisotropicChange?: (enabled: boolean) => void;
    inactive?: boolean;
}) {
    const anisotropicDisabled = inactive || value === 'proportional';
    return <>
        <SettingRow label="Segment scaling" info={INFO} inactive={inactive}
            control={<SettingSelectInput label="Segment scaling" value={value}
                options={OPTIONS} onChange={next => onChange(next as SegmentScaleMode)}/>}/>
        {anisotropic !== undefined && onAnisotropicChange && (
            <DependentRowGroup>
                <SettingRow label="3-axis (XYZ) torso & head scaling" info={ANISOTROPIC_INFO} inactive={anisotropicDisabled}
                    control={<SettingToggleSwitch label="3-axis (XYZ) torso & head scaling"
                        isToggled={anisotropic && value !== 'proportional'}
                        disabled={anisotropicDisabled}
                        onToggle={onAnisotropicChange}/>}/>
            </DependentRowGroup>
        )}
    </>;
}
