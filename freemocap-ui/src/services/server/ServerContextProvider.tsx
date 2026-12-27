import type {DiagnosticsFrame, DiagnosticsCallback} from './transport/TransportService';
import {applyTaskSnapshot} from './task-progress';
import {subscribeToStreamErrors} from './stream-errors';

// ServerContextProvider.tsx
//
// Thin consumer of TransportService. TransportService owns the WebSocket, the
// CBOR decode, and the kind-keyed dispatch; this provider subscribes to it and
// owns the Redux dispatch + frame/image rendering. It retains:
//   - the inbound frameAcknowledgment (displayImageSizes) send loop;
//   - the FrameProcessor / CanvasManager wiring (per-camera image + overlay);
//   - the subscriber-hook surface (now backed by TransportService subscribers);

import React, {ReactNode, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import { ServerContext, type ServerContextValue } from './server-context';
export { useServer, useServerOptional, ServerContext, type ServerContextValue } from './server-context';

import {ConnectionState} from "@/services/server/server-helpers/websocket-connection";
import {FrameProcessor} from "@/services/server/server-helpers/frame-processor/frame-processor";
import {CanvasManager} from "@/services/server/server-helpers/canvas-manager";
import {serverUrls} from "@/services";
import {CalibrationCaptureStore} from "@/services/server/server-helpers/calibration-capture-store";
import {FramerateStore} from "@/services/server/server-helpers/framerate-store";
import {ImageLightStore} from "@/services/server/server-helpers/image-light-store";
import {LiveBoardCheck} from "@/services/server/server-helpers/live-board-check";
import {LogStore} from "@/services/server/server-helpers/log-store";
import {
    KeypointsCallback,
    KeypointsFrame,
    ModelFramesCallback,
} from "@/components/viewport3d/KeypointsSourceContext";
import {store} from "@/store";

import {serverStateReceived, wsConnectionChanged, serverDisconnected, streamErrorReceived} from "@/store/slices/connection/connection-slice";
import {modelsReceived} from "@/store/slices/model";
import {conventionReceived} from "@/store/slices/convention";
import {calibrationCheckReceived, camerasReceived} from "@/store/slices/camera-layout";

import {TransportService} from "@/services/server/transport/TransportService";
import {
    OverlayLayer,
    type ResolvedModelFrame,
} from "@/services/server/transport/frame-types";
import type {
    CalibratedCamera,
    ModelDefinition,
    ProgressMessage,
} from "@/services/server/transport/message-contract";
import {appendOverlay, type SkeletonObservation} from "@/services/server/server-helpers/image-overlay";

const MAX_PENDING_OVERLAY_FRAMES = 6;

// Compare two already-sorted string arrays without allocating
function sortedArraysEqual(a: string[], b: string[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

export const ServerContextProvider: React.FC<{ children: ReactNode }> = ({children}) => {
    const [isConnected, setIsConnected] = useState<boolean>(false);
    const [isFailed, setIsFailed] = useState<boolean>(false);
    const [connectedCameraIds, setConnectedCameraIds] = useState<string[]>([]);

    // Service instances
    const transportRef = useRef<TransportService | null>(null);
    const connectionRequestedRef = useRef(false);
    const frameProcessorRef = useRef<FrameProcessor | null>(null);
    const canvasManagerRef = useRef<CanvasManager | null>(null);
    const framerateStoreRef = useRef<FramerateStore>(new FramerateStore());
    const [calibrationCapture] = useState(() => new CalibrationCaptureStore());
    const [boardCheck] = useState(() => new LiveBoardCheck());
    const [imageLight] = useState(() => new ImageLightStore());
    const [logStore] = useState(() => new LogStore());
    const logStoreRef = useRef<LogStore>(logStore);

    const serverFpsRef = useRef<number | null>(null);


    // Held model/cameras (for overlay image sizes + connections).
    const modelsRef = useRef<ModelDefinition[] | null>(null);
    const modelsSubscribersRef = useRef<Set<(models: ModelDefinition[]) => void>>(new Set());
    const camerasRef = useRef<CalibratedCamera[] | null>(null);

    // 3D data refs and subscriber sets (backed by TransportService below).
    const keypointsRef = useRef<KeypointsFrame | null>(null);
    const keypointsSubscribersRef = useRef<Set<KeypointsCallback>>(new Set());
    const diagnosticsRef = useRef<DiagnosticsFrame | null>(null);
    const diagnosticsSubscribersRef = useRef<Set<DiagnosticsCallback>>(new Set());
    const modelFramesRef = useRef<ResolvedModelFrame[] | null>(null);
    const modelFramesSubscribersRef = useRef<Set<ModelFramesCallback>>(new Set());

    const pendingPayloadRef = useRef<ArrayBuffer | null>(null);
    const processingFrameRef = useRef<boolean>(false);
    const pendingAckFrameNumberRef = useRef<number | null>(null);
    const frameLoopRef = useRef<number | null>(null);
    const pendingOverlaysRef = useRef<Map<number, Map<string, SkeletonObservation>>>(new Map());

    const lastCameraIdsRef = useRef<string[]>([]);

    // Initialize services once
    useEffect(() => {
        let disposed = false;
        logStoreRef.current.start();
        transportRef.current = new TransportService({
            url: serverUrls.getWebSocketUrl(),
        });
        frameProcessorRef.current = new FrameProcessor();
        canvasManagerRef.current = new CanvasManager((cameraId, light) => imageLight.receive(cameraId, light));

        const subs: (() => void)[] = [];
        const transport = transportRef.current;
        subs.push(subscribeToStreamErrors(transport, message => store.dispatch(streamErrorReceived(message))));
        subs.push(transport.subscribeToDiagnostics((frame) => {
            diagnosticsRef.current = frame;
            if (store.getState().calibrationMode.open) boardCheck.addDiagnostics(frame?.values);
            for (const cb of diagnosticsSubscribersRef.current) cb(frame);
        }));
        subs.push(transport.subscribeToCalibrationCapture((capture) => {
            calibrationCapture.receive(capture);
            for (const camera of capture?.cameras ?? []) canvasManagerRef.current?.setTrace(camera.id, camera.trace);
        }));

        subs.push(transport.subscribeToKeypoints((frame) => {
            const kf: KeypointsFrame = { pointNames: frame.names, pointSources: frame.sources };
            keypointsRef.current = kf;
            for (const cb of keypointsSubscribersRef.current) cb(kf);
        }));
        subs.push(transport.subscribeToModelFrames((models) => {
            modelFramesRef.current = models;
            for (const cb of modelFramesSubscribersRef.current) cb(models);
        }));
        subs.push(transport.subscribeToOverlay((overlay) => {
            if (store.getState().calibrationMode.open) boardCheck.addOverlay(overlay);
            if (overlay.layer !== OverlayLayer.DETECTIONS
                && overlay.layer !== OverlayLayer.REPROJECTIONS
                && overlay.layer !== OverlayLayer.BOXES) return;
            const dims = overlay.imageSize
                ?? camerasRef.current?.find((c) => c.id === overlay.cameraId)?.image_size;
            const frameOverlays = pendingOverlaysRef.current.get(overlay.frameNumber)
                ?? new Map<string, SkeletonObservation>();
            const observation: SkeletonObservation = frameOverlays.get(overlay.cameraId) ?? {
                camera_id: overlay.cameraId,
                frame_number: overlay.frameNumber,
                image_width: dims?.[0] ?? 0,
                image_height: dims?.[1] ?? 0,
                pointLayers: [], landmarkLayers: [], boxLayers: [],
            };
            // Appended, not assigned: several detectors overlay the SAME camera in one
            // frame (a pose detector and a charuco detector), and assigning let whichever
            // arrived last erase the other. Rows are name-keyed, so the union is lossless.
            const overlayModel = overlay.layer === OverlayLayer.REPROJECTIONS
                ? modelsRef.current?.find((model) => model.model_id === overlay.modelId) : undefined;
            appendOverlay(observation, overlay, overlayModel?.connections);
            frameOverlays.set(overlay.cameraId, observation);
            const pendingOverlays = pendingOverlaysRef.current;
            if (!pendingOverlays.has(overlay.frameNumber)) {
                pendingOverlays.set(overlay.frameNumber, frameOverlays);
                // Bound here as well as in dispatchFrames: requestAnimationFrame pauses
                // when the window is hidden or screen-locked, while WebSocket messages
                // keep arriving. Without an ingress cap, this map grows until V8 OOMs.
                while (pendingOverlays.size > MAX_PENDING_OVERLAY_FRAMES) {
                    const oldestKey = pendingOverlays.keys().next().value;
                    if (oldestKey === undefined) break;
                    pendingOverlays.delete(oldestKey);
                }
            }
        }));
        // Static-model + kind subscribers → Redux (change-detected on the transport).
        subs.push(transport.subscribeToModels((models) => {
            modelsRef.current = models;
            store.dispatch(modelsReceived(models));
            for (const cb of modelsSubscribersRef.current) cb(models);
        }));
        subs.push(transport.subscribeToConvention((convention) => {
            store.dispatch(conventionReceived(convention));
        }));
        subs.push(transport.subscribeToCameras((cameras) => {
            camerasRef.current = cameras;
            store.dispatch(camerasReceived(cameras));
        }));
        subs.push(transport.subscribeToCalibrationCheck((check) => {
            store.dispatch(calibrationCheckReceived(check));
        }));
        subs.push(transport.subscribeToLog((record) => {
            logStoreRef.current.add(record);
        }));
        subs.push(transport.subscribeToFramerate((message) => {
            serverFpsRef.current = message.backend_framerate.mean_frames_per_second;
            framerateStoreRef.current.updateBackend(message.backend_framerate);
        }));
        subs.push(transport.subscribeToAppState((message) => {
            const previousPid = store.getState().connection.serverPid;
            if (previousPid !== null && previousPid !== message.server_pid) {
                store.dispatch(serverDisconnected());
                store.dispatch(wsConnectionChanged(true));
            }
            if (!message.state.realtime_pipelines?.some(({alive}) => alive)) boardCheck.clear();
            const recording = message.state.capture?.recording_path;
            if (recording !== undefined && recording !== store.getState().connection.capture?.recordingPath) {
                calibrationCapture.clear();
                canvasManagerRef.current?.clearTraces();
            }
            const activeCameraIds = Object.values(message.state.camera_groups)
                .filter((group) => group.alive !== false)
                .flatMap((group) => Object.keys(group.configs));
            if (activeCameraIds.length === 0 && lastCameraIdsRef.current.length > 0) {
                for (const cameraId of lastCameraIdsRef.current) {
                    canvasManagerRef.current?.terminateWorker(cameraId);
                }
                lastCameraIdsRef.current = [];
                pendingPayloadRef.current = null;
                pendingOverlaysRef.current.clear();
                framerateStoreRef.current.clear();
                setConnectedCameraIds([]);
            }
            store.dispatch(serverStateReceived(message));
        }));
        subs.push(transport.subscribeToProgress((message) => handleProgress(message)));

        const handleBeforeUnload = (): void => {
            logStoreRef.current?.persistNow();
        };
        window.addEventListener('beforeunload', handleBeforeUnload);

        const handleStateChange = (newState: ConnectionState): void => {
            const connected = newState === ConnectionState.CONNECTED;
            setIsConnected(connected);
            store.dispatch(wsConnectionChanged(connected));
            setIsFailed(newState === ConnectionState.FAILED);

            if (newState === ConnectionState.DISCONNECTED || newState === ConnectionState.FAILED) {

                canvasManagerRef.current?.terminateAllWorkers();
                frameProcessorRef.current?.reset();
                serverFpsRef.current = null;
                processingFrameRef.current = false;
                pendingPayloadRef.current = null;
                pendingAckFrameNumberRef.current = null;
                pendingOverlaysRef.current.clear();
                lastCameraIdsRef.current = [];
                framerateStoreRef.current.clear();
                keypointsRef.current = null;
                modelFramesRef.current = null;
                modelsRef.current = null;
                camerasRef.current = null;
                setConnectedCameraIds([]);
                boardCheck.clear();
                transport.reset();
                store.dispatch(serverDisconnected());
            }
        };

        const dispatchFrames = (
            result: Awaited<ReturnType<FrameProcessor['processFramePayload']>>,
        ): void => {
            if (!result) return;

            const {frames, cameraIds} = result;
            if (frames.length > 0) {
                framerateStoreRef.current.recordFrontendFrame(frames[0].frameNumber);
            }

            const lastIds = lastCameraIdsRef.current;
            let cameraListChanged = lastIds.length !== cameraIds.size;
            if (!cameraListChanged) {
                for (const id of lastIds) {
                    if (!cameraIds.has(id)) {
                        cameraListChanged = true;
                        break;
                    }
                }
            }

            if (cameraListChanged) {
                const newIds = Array.from(cameraIds).sort();
                lastCameraIdsRef.current = newIds;

                setConnectedCameraIds(prevIds => {
                    if (!sortedArraysEqual(prevIds, newIds)) {
                        const removedCameras = prevIds.filter(id => !cameraIds.has(id));
                        for (const cameraId of removedCameras) {
                            canvasManagerRef.current?.terminateWorker(cameraId);
                        }
                        return newIds;
                    }
                    return prevIds;
                });
            }

            for (const frameData of frames) {
                const overlay = pendingOverlaysRef.current.get(frameData.frameNumber)?.get(frameData.cameraId) ?? null;
                for (const key of pendingOverlaysRef.current.keys()) {
                    if (key < frameData.frameNumber - 5) pendingOverlaysRef.current.delete(key);
                }
                canvasManagerRef.current?.sendFrameToWorker(
                    frameData.cameraId,
                    frameData.pixelBuffer,
                    frameData.width,
                    frameData.height,
                    overlay,
                );
            }
        };

        subs.push(transport.subscribeToImages((buf, frameNumber) => {
            pendingAckFrameNumberRef.current = frameNumber;
            pendingPayloadRef.current = buf;
        }));

        const processFrameLoop = (): void => {
            if (pendingAckFrameNumberRef.current !== null) {
                transport.send({
                    type: 'frameAcknowledgment',
                    frameNumber: pendingAckFrameNumberRef.current,
                    displayImageSizes: canvasManagerRef.current?.getDisplaySizes(),
                });
                pendingAckFrameNumberRef.current = null;
            }

            if (!processingFrameRef.current && pendingPayloadRef.current !== null) {
                const payload = pendingPayloadRef.current;
                pendingPayloadRef.current = null;
                processingFrameRef.current = true;
                frameProcessorRef.current!.processFramePayload(payload)
                    .then(result => { if (!disposed) dispatchFrames(result); })
                    .catch(err => { if (!disposed) console.error('Error processing frame:', err); })
                    .finally(() => { if (!disposed) processingFrameRef.current = false; });
            }

            frameLoopRef.current = requestAnimationFrame(processFrameLoop);
        };

        frameLoopRef.current = requestAnimationFrame(processFrameLoop);

        transport.on('state-change', handleStateChange);
        if (connectionRequestedRef.current) transport.connect();

        return () => {
            disposed = true;
            for (const unsub of subs) unsub();
            window.removeEventListener('beforeunload', handleBeforeUnload);
            transport.off('state-change', handleStateChange);
            transport.disconnect();
            transportRef.current = null;
            canvasManagerRef.current?.terminateAllWorkers();
            frameProcessorRef.current?.close();
            processingFrameRef.current = false;
            pendingPayloadRef.current = null;
            pendingAckFrameNumberRef.current = null;
            pendingOverlaysRef.current.clear();
            logStoreRef.current?.dispose();
            if (frameLoopRef.current !== null) {
                cancelAnimationFrame(frameLoopRef.current);
                frameLoopRef.current = null;
            }
        };
    }, []);

    const connect = useCallback((): void => {
        connectionRequestedRef.current = true;
        transportRef.current?.connect();
    }, []);

    const disconnect = useCallback((): void => {
        connectionRequestedRef.current = false;
        transportRef.current?.disconnect();
    }, []);

    const sendWebsocketMessage = useCallback((data: string | object): void => {
        transportRef.current?.send(data);
    }, []);

    const setCanvasForCamera = useCallback((cameraId: string, canvas: HTMLCanvasElement): void => {
        canvasManagerRef.current?.setCanvasForCamera(cameraId, canvas);
    }, []);

    const getFps = useCallback((cameraId: string): number | null => {
        return frameProcessorRef.current?.getFps(cameraId) ?? null;
    }, []);

    const getServerFps = useCallback((): number | null => {
        return serverFpsRef.current;
    }, []);

    const getFramerateStore = useCallback((): FramerateStore => {
        return framerateStoreRef.current;
    }, []);

    const getLogStore = useCallback((): LogStore => {
        return logStoreRef.current;
    }, []);

    const subscribeToKeypoints = useCallback((cb: KeypointsCallback): () => void => {
        keypointsSubscribersRef.current.add(cb);
        return () => { keypointsSubscribersRef.current.delete(cb); };
    }, []);

    const subscribeToModelFrames = useCallback((cb: ModelFramesCallback): () => void => {
        // Replay what is held: a subscriber that joins mid-stream (worker recreation,
        // remount) would otherwise render nothing until the next frame arrives.
        const existing = modelFramesRef.current;
        if (existing) cb(existing);
        modelFramesSubscribersRef.current.add(cb);
        return () => { modelFramesSubscribersRef.current.delete(cb); };
    }, []);

    const subscribeToDiagnostics = useCallback((cb: DiagnosticsCallback): () => void => {
        diagnosticsSubscribersRef.current.add(cb);
        cb(diagnosticsRef.current);
        return () => {diagnosticsSubscribersRef.current.delete(cb);};
    }, []);
    const getLatestDiagnostics = useCallback((): DiagnosticsFrame | null => diagnosticsRef.current, []);

    const getLatestModelFrames = useCallback((): ResolvedModelFrame[] | null => {
        return modelFramesRef.current;
    }, []);

    const subscribeToModels = useCallback((cb: (models: ModelDefinition[]) => void): () => void => {
        // Replay the held definitions: a subscriber joining mid-stream (worker recreation,
        // remount) would otherwise wait for a model_sequence change that never comes on a
        // stable pipeline.
        const existing = modelsRef.current;
        if (existing) cb(existing);
        modelsSubscribersRef.current.add(cb);
        return () => { modelsSubscribersRef.current.delete(cb); };
    }, []);

    const getModels = useCallback((): ModelDefinition[] | null => {
        return modelsRef.current;
    }, []);

    const getLatestKeypoints = useCallback((): KeypointsFrame | null => {
        return keypointsRef.current;
    }, []);

    const setOverlayVisibility = useCallback((charuco: boolean, skeleton: boolean): void => {
        canvasManagerRef.current?.setOverlayVisibility(charuco, skeleton);
    }, []);

    const setBoardView = useCallback(({enabled, traces}: {enabled: boolean; traces: boolean}): void => {
        canvasManagerRef.current?.setBoardView(enabled);
        if (!traces) canvasManagerRef.current?.clearTraces();
    }, []);

    const setLightMeasured = useCallback((enabled: boolean): void => {
        canvasManagerRef.current?.setLightMeasured(enabled);
        if (!enabled) imageLight.clear();
    }, [imageLight]);

    const updateServerConnection = useCallback((host: string, port: number): void => {
        const currentUrl = serverUrls.getWebSocketUrl();
        serverUrls.setHost(host);
        serverUrls.setPort(port);
        const newUrl = serverUrls.getWebSocketUrl();
        const transport = transportRef.current;
        if (transport && newUrl !== currentUrl) {
            transport.updateUrl(newUrl);
            transport.disconnect();
            if (connectionRequestedRef.current) transport.connect();
        }
    }, []);

    const contextValue = useMemo(() => ({
        isConnected,
        isFailed,
        connect,
        disconnect,
        sendWebsocketMessage,
        setCanvasForCamera,
        getFps,
        getServerFps,
        getFramerateStore,
        getLogStore,
        connectedCameraIds,
        updateServerConnection,
        subscribeToKeypoints,
        getLatestKeypoints,
        setOverlayVisibility,
        calibrationCapture, boardCheck, setBoardView,
        imageLight, setLightMeasured,
        subscribeToModels,
        getModels,
        subscribeToModelFrames,
        getLatestModelFrames, subscribeToDiagnostics, getLatestDiagnostics,
    }), [isConnected, isFailed, connectedCameraIds, connect, disconnect, sendWebsocketMessage,
        setCanvasForCamera, getFps, getServerFps, getFramerateStore, getLogStore,
        updateServerConnection, subscribeToKeypoints, getLatestKeypoints, setOverlayVisibility,
        calibrationCapture, boardCheck, setBoardView, imageLight, setLightMeasured,
        subscribeToModels, getModels, subscribeToModelFrames, getLatestModelFrames, subscribeToDiagnostics, getLatestDiagnostics]);

    return (
        <ServerContext.Provider value={contextValue}>
            {children}
        </ServerContext.Provider>
    );
};

function handleProgress(message: ProgressMessage): void {
    applyTaskSnapshot(message.snapshot, store.getState().pipelines, store.dispatch);
}
