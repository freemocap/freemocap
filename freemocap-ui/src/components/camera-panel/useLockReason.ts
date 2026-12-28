import {useAppSelector} from '@/store/hooks';
import {selectCameraGroup} from '@/store/slices/cameras/camera-group';

/** Why nothing that changes the images can be set right now. Undefined when it can. */
export function useLockReason(): string | undefined {
    const {isRecording, isClosing, isConnecting, isLocked} = useAppSelector(selectCameraGroup);
    if (!isLocked) return undefined;
    if (isRecording) return 'Stop the recording first';
    if (isClosing) return 'The cameras are closing';
    return isConnecting ? 'The cameras are starting' : 'Recommend is trying the exposures';
}
