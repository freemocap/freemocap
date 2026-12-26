import {useAppDispatch, useAppSelector} from '@/store/hooks';
import {
    CalibrationPhase, cancelCalibration, closeCalibrationMode, selectCalibrationModeRecordingPath, selectCalibrationPhase,
} from '@/store/slices/calibration-mode';
import './calibration-mode.css';

/** Takes the place of the tabs and says what the window is for right now. */
export function CalibrationTitleBar() {
    const dispatch = useAppDispatch();
    const phase = useAppSelector(selectCalibrationPhase);
    const calibratedPath = useAppSelector(selectCalibrationModeRecordingPath);
    const recordingPath = useAppSelector(state => state.connection.capture?.recordingPath) ?? calibratedPath;
    const isConnected = useAppSelector(state => state.connection.isConnected);
    return <header className="calibration-title-bar">
        <h1>Calibration</h1>
        {phase !== CalibrationPhase.Ready && <span title={recordingPath ?? undefined}>{recordingPath?.split(/[\\/]/).at(-1)}</span>}
        {!isConnected && <strong role="alert"><i className="icon icon-size-20 warning-icon"/>Server not connected</strong>}
        {phase === CalibrationPhase.Ready && <button type="button" onClick={() => dispatch(closeCalibrationMode())}>Close</button>}
        {phase === CalibrationPhase.Calibrating && <button type="button" onClick={() => dispatch(cancelCalibration())}>Cancel</button>}
    </header>;
}
