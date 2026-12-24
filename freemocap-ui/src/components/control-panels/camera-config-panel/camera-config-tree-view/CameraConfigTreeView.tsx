import React, {useEffect, useRef} from "react";

import {CameraTreeItem} from "./CameraTreeItem";
import {NoCamerasPlaceholder} from "./NoCamerasPlaceholder";
import {CameraHeaderActions} from "./CameraHeaderActions";
import {subscribeToCameraDeviceChanges} from "./camera-device-change";
import {
    Camera,
    detectCameras,
    selectCameras,
    selectConnectedCameras,
    selectFilterVirtualCameras,
    selectIsLoading,
    selectIsPaused,
    useAppDispatch,
    useAppSelector
} from "@/store";
import {selectIsAnyRecording} from "@/store/slices/recording/recording-slice";
import {useServer} from "@/services/server/ServerContextProvider";
import {useTranslation} from 'react-i18next';
import {IS_MAC} from '@/utils/platform';
import {cameraBackendSelected} from '@/store/slices/cameras/cameras-slice';
import {CameraBackend} from '@/store/slices/cameras/cameras-types';


export const CameraConfigTreeView: React.FC = () => {
    const dispatch = useAppDispatch();
    const backend = useAppSelector(state => state.cameras.backend);
    const {t} = useTranslation();
    const {isConnected} = useServer();

    const cameras = useAppSelector(selectCameras);
    const isLoading = useAppSelector(selectIsLoading);
    const connectedCameras = useAppSelector(selectConnectedCameras);
    const isRecording = useAppSelector(selectIsAnyRecording);
    const isPaused = useAppSelector(selectIsPaused);
    const cameraLossId = useAppSelector(state => state.connection.cameraLoss?.id ?? null);
    const filterVirtualCameras = useAppSelector(selectFilterVirtualCameras);

    const autoDetectStateRef = useRef({
        isConnected,
        isRecording,
        isLoading,
        filterVirtualCameras,
    });
    autoDetectStateRef.current = {
        isConnected,
        isRecording,
        isLoading,
        filterVirtualCameras,
    };

    useEffect(() => {
        if (isConnected && cameras.length === 0) {
            dispatch(detectCameras({filterVirtual: filterVirtualCameras}));
        }
    }, [isConnected, cameras.length, dispatch, filterVirtualCameras]);

    // The server can notice a lost camera that macOS never reports as unplugged.
    useEffect(() => {
        if (cameraLossId !== null && !isRecording) {
            dispatch(detectCameras({filterVirtual: autoDetectStateRef.current.filterVirtualCameras}));
        }
    }, [cameraLossId, isRecording, dispatch]);

    useEffect(() => subscribeToCameraDeviceChanges({
        target: IS_MAC ? navigator.mediaDevices : undefined,
        canAutoDetect: () => {
            const state = autoDetectStateRef.current;
            return state.isConnected && !state.isRecording && !state.isLoading;
        },
        onDetect: () => {
            dispatch(detectCameras({filterVirtual: autoDetectStateRef.current.filterVirtualCameras}));
        },
    }), [dispatch]);

    return (
        <div data-onboarding="camera:camera-panel" className="camera-config-sidebar-panel flex flex-col flex-1 bg-middark br-2 p-1 min-h-0 order-1">
            <div className="camera-backend-control flex items-center gap-2 p-1">
                <label htmlFor="camera-backend" className="text sm text-gray text-nowrap">Camera backend</label>
                <select id="camera-backend" value={backend} disabled={isLoading || connectedCameras.length > 0}
                        className="camera-backend-select text sm"
                        title="Close cameras before choosing a different backend"
                        onChange={event => dispatch(cameraBackendSelected(event.target.value as CameraBackend))}>
                    <option value="python">Python / OpenCV</option>
                    <option value="rust">Rust / OpenPNP</option>
                </select>
            </div>
            {/* Header */}
            <div className="camera-group-header flex flex-row flex-wrap items-center gap-1 p-1 pos-rel z-2">
                <p className="flex flex-row text md text-gray">{cameras.length} {t('cameras')}</p>
                {connectedCameras.length > 0 && (
                    <span className="text md" style={{color: 'var(--color-success)'}}>
                        {connectedCameras.length} Streaming
                    </span>
                )}
                <div className="flex-1" />
                <div data-onboarding="camera:connect-camera" className="button-group flex items-center gap-1 pos-rel">
                    <CameraHeaderActions />
                </div>
            </div>

            {/* Camera list */}
            <div data-onboarding="camera:camera-list" className="camera-list-container min-h-0 flex-1 flex flex-col overflow-y overflow-x-hidden z-1 pos-rel">
                {cameras.length === 0 ? (
                    <NoCamerasPlaceholder />
                ) : (
                    cameras
                        .slice()
                        .sort((a: Camera, b: Camera) => a.index - b.index)
                        .map((camera: Camera) => (
                            <CameraTreeItem key={camera.id} camera={camera} />
                        ))
                )}
            </div>
        </div>
    );
};
