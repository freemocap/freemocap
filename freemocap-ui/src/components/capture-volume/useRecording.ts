import {useMemo} from 'react';
import {useNavigate} from 'react-router-dom';
import {useElectronIPC} from '@/services';
import {useAppDispatch} from '@/store/hooks';
import {activeRecordingSet, splitParentAndName} from '@/store/slices/active-recording/active-recording-slice';
import {closeCalibrationMode} from '@/store/slices/calibration-mode';

/** What a finished recording is good for: its folder and its videos. */
export function useRecording(path: string | null): {openFolder: () => void; loadInPlayback: () => void} {
    const dispatch = useAppDispatch();
    const navigate = useNavigate();
    const {api} = useElectronIPC();
    return useMemo(() => ({
        openFolder: () => {
            if (path) api?.fileSystem.openFolder.mutate({path})
                .catch((error: unknown) => console.error('Failed to open recording folder:', error));
        },
        loadInPlayback: () => {
            const location = path ? splitParentAndName(path) : null;
            if (!location) return;
            dispatch(closeCalibrationMode());
            dispatch(activeRecordingSet({...location, origin: 'browsed'}));
            navigate('/playback');
        },
    }), [api, dispatch, navigate, path]);
}
