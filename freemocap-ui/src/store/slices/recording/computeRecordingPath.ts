import {ComputedRecordingPath, RecordingConfig} from './recording-types';
import {getTimestampString} from './getTimestampString';

export const computeRecordingPath = (
    recordingDirectory: string,
    config: RecordingConfig,
    timestamp?: string,
): ComputedRecordingPath => {
    const resolvedTimestamp = timestamp ?? getTimestampString();
    const parts: string[] = [];

    if (config.useTimestamp) {
        parts.push(resolvedTimestamp);
    } else {
        parts.push(config.baseName);
    }

    if (config.useIncrement) {
        parts.push(String(config.currentIncrement).padStart(3, '0'));
    }

    if (config.recordingTag) {
        parts.push(config.recordingTag);
    }

    const recordingName = parts.join('_');

    const subfolderName = config.createSubfolder
        ? config.customSubfolderName || resolvedTimestamp
        : '';

    const fullRecordingPath = config.createSubfolder
        ? `${recordingDirectory}/${subfolderName}`
        : recordingDirectory;

    return {
        recordingName,
        subfolderName,
        fullRecordingPath,
    };
};
