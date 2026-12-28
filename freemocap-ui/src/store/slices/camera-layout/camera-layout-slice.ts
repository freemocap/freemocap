import {createSlice, type PayloadAction} from '@reduxjs/toolkit';
import type {CalibratedCamera, CalibrationCheck} from '@/services/server/transport/message-contract';

export const DEFAULT_REPROJECTION_ERROR_THRESHOLD_PX = 15;
const REPROJECTION_ERROR_THRESHOLD_STORAGE_KEY = 'freemocap.reprojectionErrorThresholdPx';

function loadReprojectionErrorThresholdPx(): number {
    try {
        const stored = globalThis.localStorage?.getItem(REPROJECTION_ERROR_THRESHOLD_STORAGE_KEY);
        if (stored !== null && stored !== undefined) {
            const parsed = Number(stored);
            if (Number.isFinite(parsed) && parsed > 0) return parsed;
        }
    } catch {
        // Storage may be unavailable in non-browser or restricted contexts.
    }
    return DEFAULT_REPROJECTION_ERROR_THRESHOLD_PX;
}

/** The latest that live tracking said of the cameras. It stays when live tracking stops, so ask that first. */
interface CameraLayoutState {
    cameras: CalibratedCamera[];
    /** How well the calibration they are placed with fits. Null until enough was seen of it. */
    calibrationCheck: CalibrationCheck | null;
    /** Live reprojection error (px) at or above which the sidebar flags the calibration. */
    reprojectionErrorThresholdPx: number;
}

const initialState: CameraLayoutState = {
    cameras: [],
    calibrationCheck: null,
    reprojectionErrorThresholdPx: loadReprojectionErrorThresholdPx(),
};

export const cameraLayoutSlice = createSlice({
    name: 'cameraLayout',
    initialState,
    reducers: {
        camerasReceived: (state, action: PayloadAction<CalibratedCamera[]>) => {
            state.cameras = action.payload;
        },
        calibrationCheckReceived: (state, action: PayloadAction<CalibrationCheck | null>) => {
            state.calibrationCheck = action.payload;
        },
        reprojectionErrorThresholdChanged: (state, action: PayloadAction<number>) => {
            if (!Number.isFinite(action.payload) || action.payload <= 0) return;
            state.reprojectionErrorThresholdPx = action.payload;
            try {
                globalThis.localStorage?.setItem(REPROJECTION_ERROR_THRESHOLD_STORAGE_KEY, String(action.payload));
            } catch {
                // Ignore storage write failures.
            }
        },
    },
});

export const {
    camerasReceived,
    calibrationCheckReceived,
    reprojectionErrorThresholdChanged,
} = cameraLayoutSlice.actions;
