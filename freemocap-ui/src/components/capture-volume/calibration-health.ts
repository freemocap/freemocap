import {matchesByIndex} from '@/components/camera-views/camera-colors';
import type {CalibratedCamera, CalibrationCheck, CameraNudge} from '@/services/server/transport/message-contract';
import {splitParentAndName} from '@/store/slices/active-recording/active-recording-slice';
import type {LoadedCalibration} from '@/store/slices/calibration/calibration-types';

export enum CalibrationHealth {
    /** The server has not said yet which calibration it uses. */
    Unknown = 'unknown',
    None = 'none',
    /** Cameras are connected that it does not cover. */
    Unmatched = 'unmatched',
    HighError = 'high-error',
    Good = 'good',
}

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

interface ConnectedCamera {
    id: string;
    index: number;
}

/** The connected cameras that the calibration says nothing about. The server matches either all cameras or none, so
 *  when it matched none, their IDs tell which ones are missing. */
export function uncoveredCameras<Camera extends ConnectedCamera>(
    {cameras}: LoadedCalibration, connected: readonly Camera[], live: readonly CalibratedCamera[],
): Camera[] {
    if (live.length === 0 && matchesByIndex(cameras, connected)) return [];
    const covered = new Set(cameras.map(({id}) => id));
    for (const {id, match_kind} of live) if (match_kind !== 'unmatched') covered.add(id);
    return connected.filter(({id}) => !covered.has(id));
}

/** The folder of the recording it was made from. A file that does not say lies in that folder itself, unless it was moved. */
export function recordingPathOf({path, metadata}: LoadedCalibration): string | null {
    if (metadata.recording_info) {
        const {recording_directory: directory, recording_name} = metadata.recording_info;
        return `${directory}${directory.includes('\\') ? '\\' : '/'}${recording_name}`;
    }
    const file = splitParentAndName(path), folder = file && splitParentAndName(file.baseDirectory);
    return folder && file.recordingName.startsWith(folder.recordingName) ? file.baseDirectory : null;
}

export function calibratedAt({metadata, mtimeMs}: LoadedCalibration): number {
    const recorded = metadata.recording_info?.recording_start_timestamp.unix_timestamp_utc;
    return recorded === undefined ? mtimeMs : recorded * 1000;
}

export function calibrationHealth({calibration, isKnown, connected, live, check}: {
    calibration: LoadedCalibration | null;
    isKnown: boolean;
    connected: readonly ConnectedCamera[];
    live: readonly CalibratedCamera[];
    check: CalibrationCheck | null;
}): CalibrationHealth {
    if (calibration === null) return isKnown ? CalibrationHealth.None : CalibrationHealth.Unknown;
    // A single camera is not placed with a calibration.
    if (connected.length > 1) {
        if (uncoveredCameras(calibration, connected, live).length > 0) return CalibrationHealth.Unmatched;
        if (check?.is_high) return CalibrationHealth.HighError;
    }
    return CalibrationHealth.Good;
}

export enum NextStep { Connect = 'connect', Calibrate = 'calibrate', Record = 'record' }

/** The one step of connecting, calibrating and recording that comes next. Nothing is ever blocked by it. */
export function nextStep(connectedCount: number, health: CalibrationHealth): NextStep {
    if (connectedCount === 0) return NextStep.Connect;
    const fits = health === CalibrationHealth.Good || health === CalibrationHealth.Unknown;
    return connectedCount === 1 || fits ? NextStep.Record : NextStep.Calibrate;
}

const UNITS = [['year', 365 * DAY, 1], ['month', 30 * DAY, 2], ['week', 7 * DAY, 2], ['day', DAY, 1], ['hour', HOUR, 1], ['minute', MINUTE, 1]] as const;

export function ageText(ageMs: number): string {
    const unit = UNITS.find(([, length, from]) => ageMs >= from * length);
    if (!unit) return 'Less than a minute';
    return new Intl.NumberFormat('en', {style: 'unit', unit: unit[0], unitDisplay: 'long'}).format(Math.floor(ageMs / unit[1]));
}

/** Turns too small to be worth naming beside the others. */
const MIN_NUDGE_DEGREES = 0.2;

export function nudgeText({right_degrees, up_degrees, clockwise_degrees}: CameraNudge): string {
    const parts = ([[right_degrees, 'right', 'left'], [up_degrees, 'up', 'down'], [clockwise_degrees, 'clockwise', 'counterclockwise']] as const)
        .filter(([degrees]) => Math.abs(degrees) >= MIN_NUDGE_DEGREES)
        .sort(([a], [b]) => Math.abs(b) - Math.abs(a))
        .map(([degrees, positive, negative]) => `${Math.abs(degrees).toFixed(1)}° ${degrees > 0 ? positive : negative}`);
    return new Intl.ListFormat('en').format(parts).replace(/, and /, ' and ');
}
