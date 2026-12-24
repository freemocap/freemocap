import {RecordingConfig} from './recording-types';
import {computeRecordingPath} from './computeRecordingPath';

/** Where recordings go, without the date and time that are only set when one starts. */
export function recordingLocation(directory: string, config: RecordingConfig): string {
    const folder = config.createSubfolder && config.customSubfolderName ? `${directory}/${config.customSubfolderName}` : directory;
    if (config.useTimestamp) return folder;
    const {recordingName} = computeRecordingPath(directory, config);
    return config.createSubfolder && !config.customSubfolderName ? `${folder}/…/${recordingName}` : `${folder}/${recordingName}`;
}
