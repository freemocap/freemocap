import {serverClient} from '@/services/server/sdk';
import {useEffect, useState} from 'react';
import {useAppDispatch, useAppSelector} from '@/store';
import {serverUrls} from '@/constants/server-urls';
import {loadCalibrationToml} from '@/store/slices/calibration';
import {selectMocapRecordingPath} from '@/store/slices/mocap/mocap-slice';

interface CalibrationFileOptions {recording_path: string | null}

export function RecordingCalibrationOptions({onSelect}: {onSelect?: () => void} = {}): React.ReactElement {
    const dispatch = useAppDispatch();
    const directory = useAppSelector(selectMocapRecordingPath);
    const [options, setOptions] = useState<CalibrationFileOptions | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        setOptions(null); setError(null);
        if (!directory) return;
        void (async () => {
            try {
                const response = await serverClient().responses.calibration_file_options_freemocap_calibration_files_get({query:{recording_directory:directory},signal: controller.signal});
                if (!response.ok) throw new Error(await response.text());
                const result: CalibrationFileOptions = await response.json();
                if (controller.signal.aborted) return;
                setOptions(result);
            } catch (failure) {
                if (!controller.signal.aborted) setError(String(failure));
            }
        })();
        return () => {controller.abort();};
    }, [directory, dispatch]);

    const loadSelection = async (path: string | null): Promise<void> => {
        if (!path) throw new Error('Calibration file is unavailable.');
        setBusy(true); setError(null);
        try {
            await dispatch(loadCalibrationToml({path, force: true})).unwrap();
        } catch (failure) {setError(String(failure));}
        finally {setBusy(false);}
    };
    return <>
        <button type="button" className="calibration-menu-item"
            title={options?.recording_path ?? 'No calibration TOML in this recording'}
            disabled={busy || !options?.recording_path} onClick={() => {onSelect?.(); void loadSelection(options?.recording_path ?? null);}}>
            <svg aria-hidden="true" width="14" height="14"/>
            <span>Use recording calibration</span>
        </button>
        {error && <p role="alert" className="text-error">{error}</p>}
    </>;
}
