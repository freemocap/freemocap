import {serverClient} from '@/services/server/sdk';
import {createAsyncThunk} from "@reduxjs/toolkit";
import {TemporalConfig} from '@/types/temporal-config';
import {requestTemporalSettings} from '@/services/server/temporal-settings';
import {type AppThunk, cameraRequestsAnswered, connectCameras, RootState, selectConnectedCameras, selectSelectedCameraConfigs, selectSelectedCameras} from "@/store";
import {selectCameraGroup} from '@/store/slices/cameras/camera-group';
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
        const {applyRequestId} = getState().realtime;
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
        // The server takes the settings of the running cameras when this arrives, and applies them after the camera
        // request before it. In the middle of Recommend that is an exposure it only tried.
        await cameraRequestsAnswered();
        if (getState().realtime.applyRequestId !== applyRequestId) throw new Error('Real-time processing was changed again meanwhile.');
        // `null` attaches the pipeline to the group that runs. It stays as it is: what was checked or chosen since
        // it started waits for "Update group". Without a group the server opens the checked cameras along with the
        // pipeline. With none checked it is `null` too: `{}` and `[]` would trip its "no valid camera configs" guard.
        const running = selectConnectedCameras(getState());
        const selectedCameraConfigs = selectSelectedCameraConfigs(getState());
        const cameraConfigs = running.length === 0 && Object.keys(selectedCameraConfigs).length > 0 ? selectedCameraConfigs : null;
        const cameras = running.length > 0 ? running : selectSelectedCameras(getState());
        const chosenIds = cameras.filter(({realtimeEnabled}) => realtimeEnabled).map(({id}) => id);
        if (!boardOnly && chosenIds.length === 0 && cameras.some(({selected}) => selected)) {
            throw new Error('No camera is chosen for it. Click the lightning bolt of at least one.');
        }
        // Whatever is chosen for live tracking, a calibration is of every camera.
        const realtimeCameraIds = !boardOnly && chosenIds.length > 0 ? chosenIds : null;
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

/** What every button that connects does: open the checked cameras and, if that is chosen, start real-time processing on
 *  them. The calibration view starts tracking the board by itself. */
export const connectChosenCameras = (): AppThunk<Promise<void>> => async (dispatch, getState) => {
    if (!await dispatch(connectCameras())) return;
    const {calibrationMode, realtime} = getState();
    if (realtime.startsWithCameras && !calibrationMode.open) await dispatch(applyRealtimePipeline(realtime.pipelineConfig));
};

/** Applies what waits for the cameras to restart. Real-time processing ends with the old group, so it is started again on the new one. */
export const updateCameraGroup = (): AppThunk<Promise<void>> => async (dispatch, getState) => {
    if (selectConnectedCameras(getState()).length === 0) return dispatch(connectChosenCameras());
    const {isConnected, applyPending} = getState().realtime;
    const wasProcessing = (isConnected || applyPending) && selectCameraGroup(getState()).needsRestart;
    if (await dispatch(connectCameras()) && wasProcessing) await dispatch(applyRealtimePipeline(getState().realtime.pipelineConfig));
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
