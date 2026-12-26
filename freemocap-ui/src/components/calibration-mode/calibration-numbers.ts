import type {CameraBoardCheck} from '@/services/server/server-helpers/live-board-check';
import type {CalibrationCapture} from '@/services/server/transport/message-contract';
import type {CalibrationMetadata} from '@/store/slices/calibration/calibration-types';
import type {CalibrationCamera} from './calibration-cameras';

/** What the table says about one camera. A column nobody has numbers for is left out, and null is not known. */
export interface CameraRow {
    camera: CalibrationCamera;
    seesBoard?: boolean | null;
    sharedViews?: number | null;
    medianPx?: number | null;
    p90Px?: number | null;
}

export interface PairViews {
    ids: readonly [string, string];
    sharedViews: number;
}

export function liveRows(
    cameras: readonly CalibrationCamera[], checks: Readonly<Record<string, CameraBoardCheck>>, isCalibrated: boolean,
): CameraRow[] {
    return cameras.map(camera => {
        const check = checks[camera.id];
        return {
            camera, seesBoard: check?.sees ?? null,
            ...(isCalibrated ? {medianPx: check?.medianPx ?? null, p90Px: check?.p90Px ?? null} : {}),
        };
    });
}

export function recordingRows(cameras: readonly CalibrationCamera[], capture: CalibrationCapture | null): CameraRow[] {
    return cameras.map(camera => {
        const live = capture?.cameras.find(({id}) => id === camera.id);
        return {
            camera, seesBoard: live?.sees_board ?? null, sharedViews: live?.shared_views ?? null,
            medianPx: live?.median_error_px ?? null, p90Px: live?.p90_error_px ?? null,
        };
    });
}

export function calibratedRows(cameras: readonly CalibrationCamera[], metadata: CalibrationMetadata): CameraRow[] {
    return cameras.map(camera => {
        const error = metadata.camera_reprojection_errors.find(({camera_id}) => camera_id === camera.id);
        return {
            camera, sharedViews: metadata.camera_shared_views.find(({camera_id}) => camera_id === camera.id)?.frames,
            medianPx: error?.median_px ?? null, p90Px: error?.p90_px ?? null,
        };
    });
}

export function capturedPairs(capture: CalibrationCapture | null): PairViews[] | null {
    return capture && capture.pairs.map(({camera_ids, shared_views}) => ({ids: camera_ids, sharedViews: shared_views}));
}

export function calibratedPairs(metadata: CalibrationMetadata): PairViews[] {
    return metadata.camera_pair_shared_views.map(({camera_ids, frames}) => ({ids: camera_ids, sharedViews: frames}));
}

export function sharedViewsOf(pairs: readonly PairViews[], a: string, b: string): number {
    return pairs.find(({ids}) => ids.includes(a) && ids.includes(b))?.sharedViews ?? 0;
}

export function formatPx(px: number | null | undefined): string {
    return px === null || px === undefined ? '–' : px.toFixed(1);
}

export function formatClock(milliseconds: number): string {
    const seconds = Math.max(0, Math.floor(milliseconds / 1000));
    return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
