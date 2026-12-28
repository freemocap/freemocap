import {createSlice, type PayloadAction} from '@reduxjs/toolkit';
import type {CalibratedCamera, CalibrationCheck} from '@/services/server/transport/message-contract';

/** The latest that live tracking said of the cameras. It stays when live tracking stops, so ask that first. */
interface CameraLayoutState {
    cameras: CalibratedCamera[];
    /** How well the calibration they are placed with fits. Null until enough was seen of it. */
    calibrationCheck: CalibrationCheck | null;
}

const initialState: CameraLayoutState = {cameras: [], calibrationCheck: null};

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
    },
});

export const {camerasReceived, calibrationCheckReceived} = cameraLayoutSlice.actions;
