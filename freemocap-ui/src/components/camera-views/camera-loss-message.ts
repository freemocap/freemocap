import {CameraLoss} from '@/store/slices/connection/connection-types';

export function describeCameraLoss(loss: CameraLoss): string {
    const names = Object.entries(loss.lost_cameras).map(([id, name]) => name || id);
    const sentences = [names.length > 0
        ? `${names.length === 1 ? 'Camera' : 'Cameras'} disconnected: ${names.join(', ')}.`
        : 'The cameras stopped sending images.'];
    const remaining = loss.remaining_camera_ids.length;
    if (loss.recording_continues) {
        sentences.push(`Still recording with ${remaining} ${remaining === 1 ? 'camera' : 'cameras'}. ` +
            'The missing video is filled with black frames.');
    } else if (remaining > 0) {
        sentences.push(`Still streaming with ${remaining} ${remaining === 1 ? 'camera' : 'cameras'}.`);
    }
    if (loss.saved_recording_path) sentences.push(`The recording ended and was saved to ${loss.saved_recording_path}.`);
    if (loss.recording_error) sentences.push(`The recording ended and could not be saved: ${loss.recording_error}`);
    if (loss.restart_error) sentences.push(`The other cameras could not be restarted: ${loss.restart_error}`);
    return sentences.join(' ');
}
