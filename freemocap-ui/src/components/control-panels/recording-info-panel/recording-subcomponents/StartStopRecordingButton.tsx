import React, {useEffect, useState} from 'react';
import clsx from 'clsx';
import {useTranslation} from 'react-i18next';

interface StartStopButtonProps {
    isRecording: boolean;
    isPending: boolean;
    countdown: number | null;
    recordingStartTime: number | null;
    /** The cameras are connected and calibrated. */
    isNextStep?: boolean;
    onClick: () => void;
}

const formatDuration = (seconds: number): string => {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    const parts: string[] = [];
    if (hours > 0) parts.push(hours.toString().padStart(2, '0'));
    parts.push(minutes.toString().padStart(2, '0'));
    parts.push(secs.toString().padStart(2, '0'));
    return parts.join(':');
};

export const StartStopRecordingButton: React.FC<StartStopButtonProps> = ({
    isRecording, isPending, countdown, recordingStartTime, isNextStep = false, onClick,
}) => {
    const [recordingDuration, setRecordingDuration] = useState<number>(0);
    const {t} = useTranslation();

    useEffect(() => {
        if (!isRecording || !recordingStartTime || isPending) {
            setRecordingDuration(0);
            return;
        }
        const update = () => setRecordingDuration(Math.floor((Date.now() - recordingStartTime) / 1000));
        update();
        const interval = setInterval(update, 1000);
        return () => clearInterval(interval);
    }, [isRecording, recordingStartTime, isPending]);

    // The button never gates itself. `isRecording` is live server truth
    // (app_state.recording_in_progress) and only decides whether a click sends start
    // or stop; `isPending` only drives the in-flight label. The button always sends —
    // the server reconciles the request and reports back.
    const label = countdown !== null && countdown > 0 ? t('startingIn', {countdown})
        : isPending ? t(isRecording ? 'stopping' : 'starting') : t(isRecording ? 'stopRecordingButton' : 'startRecordingButton');
    return <button
        type="button"
        data-onboarding="recording:start-recording"
        className={clsx('record-button', isRecording && 'is-recording', isNextStep && 'is-next',
            (isPending || Boolean(countdown)) && 'is-pending')}
        onClick={onClick}
    >
        {label}
        {isRecording && !isPending && <time>{formatDuration(recordingDuration)}</time>}
    </button>;
};
