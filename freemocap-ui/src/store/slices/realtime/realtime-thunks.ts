import {serverClient} from '@/services/server/sdk';
import {createAsyncThunk} from "@reduxjs/toolkit";
import {TemporalConfig} from '@/types/temporal-config';
import {requestTemporalSettings} from '@/services/server/temporal-settings';
import {type AppThunk, connectCameras, RootState, selectRealtimeEnabledCameraConfigs, selectSelectedCameraConfigs} from "@/store";
import {serverUrls} from "@/services";
import type {CameraNodeConfig, PipelineApplyResponse, RealtimePipelineConfig} from "@/store/slices/realtime/realtime-types";
import {CalibrationBoardMode} from '@/store/slices/calibration/calibration-types';
import {selectCalibrationConfig, selectLoadedCalibration} from "@/store/slices/calibration/calibration-slice";
import {loadRealtimeCalibrationDefault} from '@/store/slices/calibration/calibration-thunks';
import {getDetailedErrorMessage} from '@/store/slices/thunk-helpers';
import {realtimeExecutionSettings} from './realtime-settings';
import {checkStartupStopped} from '@/services/server/startup-stopped';

/** Live tracking uses the board of the loaded calibration, which can be another one than is entered for the next
 *  calibration. While calibrating it is the entered one that is held up. */
function boardToTrack(state: RootState): Pick<CameraNodeConfig, 'charuco_board' | 'charuco_board_mode'> {
    const {boardMode, charucoBoard} = selectCalibrationConfig(state);
    const saved = selectLoadedCalibration(state)?.metadata.board;
    const savedBoard = saved && {
        squares_x: saved.squares_x,
        squares_y: saved.squares_y,
        square_length_mm: saved.square_length_mm,
        marker_length_ratio: saved.marker_length_ratio,
        aruco_dictionary_enum: saved.aruco_dictionary_enum,
    };
    if (!state.calibrationMode.open && savedBoard) {
        return {charuco_board: savedBoard, charuco_board_mode: CalibrationBoardMode.EXPLICIT};
    }
    if (boardMode === CalibrationBoardMode.AUTO && savedBoard) {
        return {charuco_board: {...savedBoard, square_length_mm: charucoBoard.square_length_mm}, charuco_board_mode: boardMode};
    }
    return {charuco_board: charucoBoard, charuco_board_mode: boardMode};
}

export const applyRealtimePipeline = createAsyncThunk<
    PipelineApplyResponse,
    RealtimePipelineConfig,
    { state: RootState }
>(
    'realtime/apply',
    async (realtimeConfig, {getState, dispatch}) => {
        const boardOnly = getState().calibrationMode.open;
        const isDlc = !boardOnly && realtimeConfig.camera_node_config.detector_type === 'dlc';
        // A new calibration does not depend on the one before, which may be the very reason to make it.
        const needsCalibration = !boardOnly && (!isDlc || realtimeConfig.aggregator_config.triangulation_enabled);
        if (needsCalibration && getState().calibration.loadRequestId) throw new Error('Wait for the selected calibration to finish loading.');
        // Null is the product's default-calibration selection. The backend also
        // resolves null independently; load it here to keep the displayed file
        // and board definition in agreement before submitting the live config.
        if (!isDlc && !selectLoadedCalibration(getState()) && !getState().calibration.loadRequestId) {
            const selection = await dispatch(loadRealtimeCalibrationDefault());
            if (needsCalibration && loadRealtimeCalibrationDefault.rejected.match(selection) && !selectLoadedCalibration(getState())) {
                throw new Error(selection.payload ?? selection.error.message ?? 'Could not load the most recent calibration.');
            }
        }
        // The UI's per-camera `selected` / `realtimeEnabled` flags are hints, not gates.
        // When the UI has an explicit camera selection, send it so the server connects
        // (or reconfigures) exactly those cameras alongside the pipeline. When it does
        // not, send `null` for both fields — the server then attaches the pipeline to
        // whatever camera group is already live. Sending `{}` / `[]` here would trip the
        // server's "no valid camera configs" guard instead of falling through to that
        // existing-group path.
        const selectedCameraConfigs = selectSelectedCameraConfigs(getState());
        const cameraConfigs = Object.keys(selectedCameraConfigs).length > 0 ? selectedCameraConfigs : null;
        const realtimeEnabledIds = Object.keys(selectRealtimeEnabledCameraConfigs(getState()));
        // Whatever is chosen for live tracking, a calibration is of every camera.
        const realtimeCameraIds = !boardOnly && realtimeEnabledIds.length > 0 ? realtimeEnabledIds : null;
        if (needsCalibration && getState().calibration.loadRequestId) throw new Error('Wait for the selected calibration to finish loading.');
        const calibrationTomlPath = selectLoadedCalibration(getState())?.path ?? null;

        const configWithBoard = realtimeExecutionSettings({
            ...realtimeConfig,
            camera_node_config: {
                ...realtimeConfig.camera_node_config,
                ...boardToTrack(getState()),
            },
            aggregator_config: {
                ...realtimeConfig.aggregator_config,
                calibration_toml_path: calibrationTomlPath,
            },
        }, getState().mocap.config.dlcExecutionProvider ?? 'cpu');

        const response = await serverClient().responses.pipeline_apply_endpoint_freemocap_realtime_apply_post({headers: {'Content-Type': 'application/json'}, body: {
                realtimeConfig: configWithBoard,
                cameraConfigs,
                realtimeCameraIds,
                boardOnly,
            }});

        if (!response.ok) {
            await checkStartupStopped(response);
            throw new Error(`Failed to apply realtime: ${await getDetailedErrorMessage(response)}`);
        }

        return response.json() as Promise<PipelineApplyResponse>;
    }
);

/** Connect the chosen cameras and start real-time processing on them. */
export const connectCamerasForRealtime = (): AppThunk<Promise<void>> => async (dispatch, getState) => {
    if (await dispatch(connectCameras())) await dispatch(applyRealtimePipeline(getState().realtime.pipelineConfig));
};

export const closePipeline = createAsyncThunk<void, void, { state: RootState }>(
    'realtime/close',
    async () => {
        const response = await serverClient().responses.stop_realtime_pipelines();

        if (!response.ok) {
            throw new Error(`Failed to close realtime: ${await getDetailedErrorMessage(response)}`);
        }
    }
);

export const resetSkeletonFitter = createAsyncThunk<void, void, { state: RootState }>(
    'realtime/resetSkeletonFitter',
    async () => {
        const response = await serverClient().responses.reset_skeleton_fitter_endpoint_freemocap_realtime_reset_skeleton_fitter_post();

        if (!response.ok) {
            throw new Error(`Failed to reset skeleton fitter: ${await getDetailedErrorMessage(response)}`);
        }
    }
);

export const fetchTemporalConfig = createAsyncThunk('realtime/readTemporal', async () => {
    return requestTemporalSettings();
});

export const applyTemporalConfig = createAsyncThunk('realtime/applyTemporal', async (config: TemporalConfig) => {
    return requestTemporalSettings(config);
});
