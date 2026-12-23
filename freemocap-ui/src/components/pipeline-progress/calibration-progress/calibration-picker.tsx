import {type ReactNode, useCallback, useEffect, useRef, useState} from 'react';
import {RecordingCalibrationOptions} from '@/components/mocap-setup/RecordingCalibrationOptions';
import ButtonSm from '@/components/ui-components/ButtonSm';
import {useElectronIPC, useServer} from '@/services';
import {useAppDispatch, useAppSelector} from '@/store';
import {
    calibrationAutoLoadDismissed,
    calibrationLoadedFromBundle,
    loadCalibrationToml,
    loadMostRecentCalibration,
    selectLoadedCalibration,
} from '@/store/slices/calibration';

const MOST_RECENT_FILENAME = 'last_successful_camera_calibration.toml';

interface CalibrationPickerProps {
    isPlayback: boolean;
    disabled: boolean;
}

function MenuItem({selected = false, disabled = false, onClick, children}: {
    selected?: boolean; disabled?: boolean; onClick?: () => void; children: ReactNode;
}) {
    return <button type="button" className="calibration-menu-item" aria-current={selected || undefined}
        disabled={disabled} onClick={onClick}>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16">
            {selected && <path d="M3 8.5L6.5 12L13 4.5" fill="none" stroke="currentColor" strokeWidth="2"/>}
        </svg>
        <span>{children}</span>
    </button>;
}

/** Shows which calibration is in use and chooses another. Creating one is a separate action. */
export default function CalibrationPicker({isPlayback, disabled}: CalibrationPickerProps) {
    const dispatch = useAppDispatch();
    const {api, isElectron} = useElectronIPC();
    const {isConnected} = useServer();
    const path = useAppSelector(selectLoadedCalibration)?.path ?? null;
    const [open, setOpen] = useState(false);
    const container = useRef<HTMLDivElement>(null);
    const close = useCallback(() => setOpen(false), []);

    useEffect(() => {
        if (!open) return;
        const outside = (event: MouseEvent) => {
            if (!container.current?.contains(event.target as Node)) close();
        };
        const escape = (event: KeyboardEvent) => {if (event.key === 'Escape') close();};
        document.addEventListener('mousedown', outside);
        document.addEventListener('keydown', escape);
        return () => {
            document.removeEventListener('mousedown', outside);
            document.removeEventListener('keydown', escape);
        };
    }, [open, close]);

    const filename = path?.split(/[\\/]/).pop() ?? null;
    const isMostRecent = filename === MOST_RECENT_FILENAME;

    const chooseFile = async () => {
        close();
        const chosen: string | null | undefined = await api?.fileSystem.selectTomlFile.mutate();
        if (!chosen) return;
        dispatch(calibrationAutoLoadDismissed(null));
        void dispatch(loadCalibrationToml({path: chosen, force: true}));
    };
    const clear = () => {
        close();
        dispatch(calibrationAutoLoadDismissed(path));
        dispatch(calibrationLoadedFromBundle(null));
    };

    return <div ref={container} className="calibration-picker">
        <div className="calibration-picker-current" title={path ?? undefined}>
            <span className="calibration-panel-muted">Using</span>
            <span className="calibration-picker-name">
                {isMostRecent ? 'Most recent calibration' : filename ?? 'No calibration'}
            </span>
        </div>
        <ButtonSm text="Change" buttonType="secondary" rightSideIcon="dropdown" className="calibration-panel-button"
            onClick={() => setOpen(current => !current)}/>
        {open && <div className="calibration-menu elevated-sharp" role="group" aria-label="Choose a calibration">
            {filename && !isMostRecent && <MenuItem selected onClick={close}>{filename}</MenuItem>}
            {isPlayback && <RecordingCalibrationOptions onSelect={close}/>}
            <MenuItem selected={isMostRecent} disabled={!isConnected || disabled}
                onClick={() => {close(); void dispatch(loadMostRecentCalibration());}}>Most recent calibration</MenuItem>
            <MenuItem disabled={!isElectron || disabled} onClick={() => void chooseFile()}>Choose a file…</MenuItem>
            {isPlayback && path && <MenuItem onClick={clear}>Clear calibration</MenuItem>}
        </div>}
    </div>;
}
