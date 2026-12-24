import React from 'react';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import {cameraLossDismissed} from '@/store/slices/connection/connection-slice';
import IconButton from '@/components/ui-components/IconButton';
import {describeCameraLoss} from './camera-loss-message';

export const CameraLossNotice: React.FC = () => {
    const dispatch = useAppDispatch();
    const loss = useAppSelector(state => state.connection.cameraLoss);
    const dismissedId = useAppSelector(state => state.connection.dismissedCameraLossId);
    if (loss === null || loss.id === dismissedId) return null;
    return (
        <div role="alert" className="update-banner update-banner-error"
             style={{position: 'fixed', top: 0, left: 0, right: 0, zIndex: 260}}>
            <span className="text sm">{describeCameraLoss(loss)}</span>
            <IconButton icon="close-icon" className="icon-size-25 p-01" ariaLabel="Dismiss camera notice"
                        onClick={() => dispatch(cameraLossDismissed())} />
        </div>
    );
};
