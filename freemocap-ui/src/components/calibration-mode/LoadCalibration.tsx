import {useState} from 'react';
import ImportVideosModal from '@/components/control-panels/mocap-control-panel/ImportVideosModal';
import ButtonSm from '@/components/ui-components/ButtonSm';
import DropdownButton from '@/components/ui-components/DropdownButton';
import {useElectronIPC} from '@/services';
import {useAppDispatch} from '@/store/hooks';
import {
    calibrateRecording, calibrationAutoLoadDismissed, loadCalibrationToml, loadMostRecentCalibration,
} from '@/store/slices/calibration';

/** Everything but recording that gets a calibration. */
export function LoadCalibration() {
    const dispatch = useAppDispatch();
    const {api, isElectron} = useElectronIPC();
    const [isImporting, setIsImporting] = useState(false);
    const loadFile = async () => {
        const path = await api?.fileSystem.selectTomlFile.mutate();
        if (!path) return;
        dispatch(calibrationAutoLoadDismissed(null));
        void dispatch(loadCalibrationToml({path, force: true}));
    };
    const item = (text: string, onClick: () => void, needsApp = true) => <ButtonSm text={text} className="full-width"
        textClass="text-align-left" disabled={needsApp && !isElectron} onClick={onClick}/>;
    return <>
        <DropdownButton containerClassName="calibration-load" dropdownClassName="calibration-source-menu"
            buttonProps={{text: 'Load', rightSideIcon: 'dropdown'}} dropdownItems={<>
                {item('Most recent calibration', () => void dispatch(loadMostRecentCalibration()), false)}
                {item('Calibration file (TOML)…', () => void loadFile())}
                {item('Calibrate from videos…', () => setIsImporting(true))}
            </>}/>
        <ImportVideosModal open={isImporting} onClose={() => setIsImporting(false)} defaultNameTag="imported_calibration"
            onImported={({recordingPath}) => {
                dispatch(calibrationAutoLoadDismissed(null));
                void dispatch(calibrateRecording({recordingPath}));
            }}/>
    </>;
}
