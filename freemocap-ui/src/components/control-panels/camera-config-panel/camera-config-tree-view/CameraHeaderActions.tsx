import React, {useCallback, useEffect, useState} from "react";

import {useAppDispatch, useAppSelector} from "@/store";
import {
    camerasConnectOrUpdate,
    closeCameras,
    pauseUnpauseCameras,
    refreshCameras,
} from "@/store/slices/cameras/cameras-thunks";
import {recommendExposureForAll, selectConnectedCameras, selectFilterVirtualCameras, selectIsLoading, selectIsPaused} from "@/store/slices/cameras";
import {selectIsAnyRecording} from "@/store/slices/recording/recording-slice";
import {IS_MAC} from '@/utils/platform';
import {useTranslation} from 'react-i18next';
import IconButton from "@/components/ui-components/IconButton";
import ButtonSm from "@/components/ui-components/ButtonSm";

export const CameraHeaderActions: React.FC = () => {
    const dispatch = useAppDispatch();
    const {t} = useTranslation();
    const [isStoppingCameras, setIsStoppingCameras] = useState(false);
    const [isRefreshing, setIsRefreshing] = useState(false);

    const isLoading = useAppSelector(selectIsLoading);
    const isPaused = useAppSelector(selectIsPaused);
    const connectedCameras = useAppSelector(selectConnectedCameras);
    const hasUnconnectedCameras = useAppSelector(state => IS_MAC && state.cameras.cameras.some(
        camera => camera.selected && camera.connectionStatus !== 'connected'));
    const isRecording = useAppSelector(selectIsAnyRecording);
    const filterVirtualCameras = useAppSelector(selectFilterVirtualCameras);

    useEffect(() => {
        if (isStoppingCameras && connectedCameras.length === 0) {
            setIsStoppingCameras(false);
        }
    }, [isStoppingCameras, connectedCameras.length]);

    const handleRefresh = useCallback(async () => {
        setIsRefreshing(true);
        await dispatch(refreshCameras({filterVirtual: filterVirtualCameras}));
        setIsRefreshing(false);
    }, [dispatch, filterVirtualCameras]);

    const handleUpdate = useCallback(() => {
        dispatch(camerasConnectOrUpdate());
    }, [dispatch]);

    const handleStop = useCallback(() => {
        setIsStoppingCameras(true);
        dispatch(closeCameras());
    }, [dispatch]);

    const handlePauseUnpause = useCallback(() => {
        dispatch(pauseUnpauseCameras());
    }, [dispatch]);

    const refreshText = IS_MAC && connectedCameras.length > 0 ? t('refreshCameras') : t('detectCameras');

    const handleRecommendExposure = useCallback(() => {
        dispatch(recommendExposureForAll());
    }, [dispatch]);

    return (
        <>
            <IconButton
                icon={isRefreshing ? 'loader-icon' : 'refresh-icon'}
                ariaLabel={refreshText}
                onClick={handleRefresh}
                tooltip
                tooltipText={isRecording ? t('stopRecordingFirst') : refreshText}
                tooltipPosition="pos-bottom"
                disabled={isRecording || isRefreshing || isStoppingCameras}
            />

            <IconButton
                icon="recommendexposure-icon"
                ariaLabel={t('recommendExposureAll')}
                onClick={handleRecommendExposure}
                tooltip
                tooltipText={isRecording ? t('stopRecordingFirst') : t('recommendExposureAll')}
                tooltipPosition="pos-bottom"
                disabled={connectedCameras.length === 0 || isLoading || isRecording || isStoppingCameras}
            />

            {(connectedCameras.length === 0 || (hasUnconnectedCameras && !isRecording)) && (
                <ButtonSm
                    text={isLoading ? t('connecting') : t('connectCameras')}
                    iconClass={isLoading ? '' : ''}
                    onClick={handleUpdate}
                    textColor="text-black"
                    className={`secondary connection-idle-outline${isLoading ? ' disabled' : ''}`}
                    tooltip
                    tooltipText={t('connectCameras')}
                    tooltipPosition="pos-bottom-right"
                />
            )}
            {connectedCameras.length > 0 && (
                <>
                    <IconButton
                        icon={isPaused ? 'play-icon' : 'pause-icon'}
                        onClick={handlePauseUnpause}
                        tooltip
                        tooltipText={isRecording ? t('stopRecordingFirst') : isPaused ? t('resumeStreaming') : t('pauseStreaming')}
                        tooltipPosition="pos-bottom-right"
                        disabled={isRecording}
                    />
                    <IconButton
                        icon={isStoppingCameras ? 'loader-icon' : 'stopstreaming-icon'}
                        onClick={handleStop}
                        tooltip
                        tooltipText={isRecording ? t('stopRecordingFirst') : t('closeAllCameras')}
                        tooltipPosition="pos-bottom-right"
                        disabled={isRecording || isStoppingCameras}
                    />
                </>
            )}
        </>
    );
};
