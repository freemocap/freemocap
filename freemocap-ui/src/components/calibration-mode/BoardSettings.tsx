import {useState} from 'react';
import SettingSelectInput from '@/components/common/settings-layout/setting-select-input';
import charucoSettingsImage from '@/assets/images/charuco_settings.webp';
import AnchoredInfo from '@/components/ui-components/AnchoredInfo';
import {InputWithUnit} from '@/components/ui-components/ValueSelector';
import {EXTERNAL_URLS} from '@/constants/external-urls';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import {calibrationConfigUpdated, selectCalibrationConfig} from '@/store/slices/calibration';
import {CalibrationBoardMode, type CharucoBoardConfig} from '@/store/slices/calibration/calibration-types';

const LAYOUTS = {'5x3': {squares_x: 5, squares_y: 3}, '7x5': {squares_x: 7, squares_y: 5}} as const;
type Layout = 'auto' | keyof typeof LAYOUTS | 'custom';

const OPTIONS: ReadonlyArray<{value: Layout; label: string}> = [
    {value: 'auto', label: 'Auto'}, {value: '5x3', label: '5 × 3'}, {value: '7x5', label: '7 × 5'}, {value: 'custom', label: 'Custom'},
];

export function boardLayout(mode: CalibrationBoardMode, board: CharucoBoardConfig): Layout {
    if (mode === CalibrationBoardMode.AUTO) return 'auto';
    const layout = `${board.squares_x}x${board.squares_y}`;
    return layout in LAYOUTS ? layout as keyof typeof LAYOUTS : 'custom';
}

export function BoardSettings() {
    const dispatch = useAppDispatch();
    const {boardMode, charucoBoard} = useAppSelector(selectCalibrationConfig);
    // A custom board can happen to have the squares of a standard one.
    const [isCustom, setIsCustom] = useState(false);
    const layout = isCustom ? 'custom' : boardLayout(boardMode, charucoBoard);
    const update = (board: Partial<CharucoBoardConfig>, mode = boardMode) =>
        dispatch(calibrationConfigUpdated({boardMode: mode, charucoBoard: {...charucoBoard, ...board}}));
    const choose = (chosen: Layout) => {
        setIsCustom(chosen === 'custom');
        if (chosen === 'auto') update({}, CalibrationBoardMode.AUTO);
        else update(chosen === 'custom' ? {} : LAYOUTS[chosen], CalibrationBoardMode.EXPLICIT);
    };
    const count = (key: 'squares_x' | 'squares_y', ariaLabel: string) => <InputWithUnit value={charucoBoard[key]}
        min={2} max={20} ariaLabel={ariaLabel} onChange={value => update({[key]: value})}/>;
    return <section>
        <h3>Charuco board<AnchoredInfo title="Charuco board" imageSrc={charucoSettingsImage}
            text="Auto finds out whether the board has 5 × 3 or 7 × 5 squares, but not how large it was printed. Measure one black square exactly and enter its length."
            link={{label: 'Download ChArUco board', url: EXTERNAL_URLS.CALIBRATION_GUIDE}}/></h3>
        <div className="calibration-row"><span>Squares</span>
            <SettingSelectInput label="Squares" value={layout} options={OPTIONS} onChange={choose}/></div>
        {layout === 'custom' && <div className="calibration-row"><span>Columns × rows</span>
            <span className="calibration-squares">{count('squares_x', 'Columns')}×{count('squares_y', 'Rows')}</span></div>}
        <div className="calibration-row"><span>Square length, mm</span>
            <InputWithUnit value={charucoBoard.square_length_mm} min={1} max={9999999} step={0.1} ariaLabel="Square length in mm"
                onChange={value => update({square_length_mm: value})}/></div>
    </section>;
}
