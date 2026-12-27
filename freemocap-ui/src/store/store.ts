import {configureStore} from "@reduxjs/toolkit";
import {cameraConfigListenerMiddleware} from "@/store/camera-config-listener";
import {calibrationSelectionListenerMiddleware} from './calibration-selection-listener';
import {persistenceListenerMiddleware} from "@/store/persistence-listener";
import {cameraSlice} from "@/store/slices/cameras";
import {recordingSlice} from "@/store/slices/recording";
import {videosSlice} from "@/store/slices/videos";
import {realtimeSlice} from "@/store/slices/realtime";
import {connectionSlice} from "@/store/slices/connection";
import {calibrationSlice} from "@/store/slices/calibration/calibration-slice";
import {calibrationModeSlice} from "@/store/slices/calibration-mode/calibration-mode-slice";
import {mocapSlice} from "@/store/slices/mocap/mocap-slice";
import {localeSlice} from "@/store/slices/locale";
import {pipelinesSlice} from "@/store/slices/pipelines/pipelines-slice";
import {blenderSlice} from "@/store/slices/blender/blender-slice";
import {ffmpegSlice} from "@/store/slices/ffmpeg/ffmpeg-slice";
import {recordingStatusSlice} from "@/store/slices/recording-status/recording-status-slice";
import {activeRecordingSlice} from "@/store/slices/active-recording/active-recording-slice";
import playbackDataReducer from "@/store/slices/playback-data/playback-data-slice";
import { modelSlice } from "@/store/slices/model";
import { conventionSlice } from "@/store/slices/convention";
import { cameraLayoutSlice } from "@/store/slices/camera-layout";
import { cameraPanelSlice } from "@/store/slices/camera-panel";
import {processingStagesSlice} from "@/store/slices/processing-stages";

export const store = configureStore({
    middleware: (getDefaultMiddleware) =>
        getDefaultMiddleware()
            .concat(cameraConfigListenerMiddleware.middleware)
            .concat(calibrationSelectionListenerMiddleware.middleware)
            .concat(persistenceListenerMiddleware.middleware),
    reducer: {
        cameras: cameraSlice.reducer,
        recording: recordingSlice.reducer,
        videos: videosSlice.reducer,
        realtime: realtimeSlice.reducer,
        connection: connectionSlice.reducer,
        calibration: calibrationSlice.reducer,
        calibrationMode: calibrationModeSlice.reducer,
        mocap: mocapSlice.reducer,
        locale: localeSlice.reducer,
        pipelines: pipelinesSlice.reducer,
        blender: blenderSlice.reducer,
        ffmpeg: ffmpegSlice.reducer,
        recordingStatus: recordingStatusSlice.reducer,
        activeRecording: activeRecordingSlice.reducer,
        playbackData: playbackDataReducer,
        model: modelSlice.reducer,
        convention: conventionSlice.reducer,
        cameraLayout: cameraLayoutSlice.reducer,
        cameraPanel: cameraPanelSlice.reducer,
        processingStages: processingStagesSlice.reducer,
    },
});
