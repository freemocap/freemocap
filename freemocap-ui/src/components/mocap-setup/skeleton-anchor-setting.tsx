import SettingRow from '@/components/common/settings-layout/setting-row';
import SettingSelectInput from '@/components/common/settings-layout/setting-select-input';

const OPTIONS = [
    {value: 'weighted', label: 'Reliability-weighted (auto)'},
    {value: 'pelvis', label: 'Pelvis'},
    {value: 'skull', label: 'Head (skull)'},
    {value: 'thoracic', label: 'Chest'},
    {value: 'left_carpals', label: 'Left wrist'},
    {value: 'right_carpals', label: 'Right wrist'},
];

const INFO = {
    title: 'Skeleton anchor',
    text: <p>Choose how the connected skeleton is positioned. Reliability-weighted (auto)
        anchors continuously to the most cleanly tracked segments without hard-pinning one body part.
        Selecting a specific segment pins the skeleton to that segment when visible.</p>,
};

export default function SkeletonAnchorSetting({value, onChange, inactive}: {
    value: string;
    onChange: (value: string) => void;
    /** The stage that uses the anchor is switched off: the row stays on screen, dimmed. */
    inactive?: boolean;
}) {
    return <SettingRow label="Skeleton anchor" info={INFO} inactive={inactive}
        control={<SettingSelectInput label="Skeleton anchor" value={value}
            options={OPTIONS} onChange={onChange}/>}/>;
}
