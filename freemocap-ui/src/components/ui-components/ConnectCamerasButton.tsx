import type {ComponentProps} from 'react';
import {useTranslation} from 'react-i18next';
import ButtonSm from './ButtonSm';
import {useAppDispatch, useAppSelector} from '@/store/hooks';
import {selectIsLoading} from '@/store/slices/cameras/cameras-selectors';
import {connectCameras} from '@/store/slices/cameras/cameras-thunks';

/** Connects the cameras that are checked in the camera list. */
export function ConnectCamerasButton({className = '', ...props}: Partial<ComponentProps<typeof ButtonSm>>) {
    const dispatch = useAppDispatch();
    const {t} = useTranslation();
    const isLoading = useAppSelector(selectIsLoading);
    return <ButtonSm {...props} text={isLoading ? t('connecting') : t('connectCameras')} textColor="text-black"
        className={`accent ${isLoading ? 'disabled' : ''} ${className}`} onClick={() => { void dispatch(connectCameras()); }}/>;
}
