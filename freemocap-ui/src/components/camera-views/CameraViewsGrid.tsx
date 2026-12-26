import React, {useEffect, useMemo} from "react";
import ReactGridLayout, {noCompactor} from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import {CameraViewWithOverlay} from "./CameraViewWithOverlay";
import {useAppSelector} from "@/store/hooks";
import {selectAutoApply, selectCameras, selectIsLoading} from "@/store/slices/cameras/cameras-selectors";
import {imageAspect} from "@/store/slices/cameras/cameras-types";
import {selectIsAnyRecording} from "@/store/slices/recording/recording-slice";
import {useGridLayout} from "@/hooks/useGridLayout";
import CameraEmptyState from "@/components/ui-components/camerasEmptyState";
import {CalibrationTile} from "@/components/calibration-mode/CalibrationTile";
import {calibrationCameras} from "@/components/calibration-mode/calibration-cameras";
import {useSortedCameras} from "@/hooks/useSortedCameras";
import {useServer} from "@/services/server/server-context";
import {CalibrationPhase, selectCalibrationModeOpen, selectCalibrationPhase} from "@/store/slices/calibration-mode";

interface CameraViewsGridProps {
    manualColumns: number | null;
    resetKey: number;
}

export const CameraViewsGrid: React.FC<CameraViewsGridProps> = ({ manualColumns, resetKey }) => {
    const {setBoardView} = useServer();
    const isCalibrating = useAppSelector(selectCalibrationModeOpen);
    const phase = useAppSelector(selectCalibrationPhase);
    const showsTraces = phase === CalibrationPhase.Recording || phase === CalibrationPhase.Calibrating;
    useEffect(() => setBoardView({enabled: isCalibrating, traces: isCalibrating && showsTraces}),
        [setBoardView, isCalibrating, showsTraces]);
    const isRecording = useAppSelector(selectIsAnyRecording);
    const isLoading = useAppSelector(selectIsLoading);
    const isAutoApply = useAppSelector(selectAutoApply);
    const cameras = useAppSelector(selectCameras);

    const sortedCameras = useSortedCameras();
    const sortedCameraIds = useMemo(() => sortedCameras.map(({id}) => id), [sortedCameras]);
    // Portrait and landscape cameras need different tiles, and a board has to be recognizable in all of them.
    const firstCamera = isCalibrating ? cameras.find(({id}) => id === sortedCameraIds[0]) : undefined;
    const colored = useMemo(() => calibrationCameras(sortedCameras), [sortedCameras]);

    const configFingerprint = useMemo(() => {
        return cameras
            .map((cam) => {
                const cfg = cam.actualConfig;
                return `${cam.id}:${cfg.rotation}:${cfg.resolution.width}x${cfg.resolution.height}`;
            })
            .join("|");
    }, [cameras]);

    const {
        containerRef,
        width,
        layout,
        gridHandlers,
        gridConfig,
    } = useGridLayout({
        itemIds: sortedCameraIds,
        margin: [4, 4],
        manualColumns,
        imageAspect: firstCamera && imageAspect(firstCamera.actualConfig),
        resetKey,
        measureParent: true,
        extraResetDeps: [configFingerprint],
    });

    if (sortedCameraIds.length === 0) {
        return (
            <div
                ref={containerRef}
                className="streaming-empty-state video-container flex flex-row flex-wrap gap-2 flex-1 flex-start mt-1"
           
            >
              <CameraEmptyState />
            </div>
        );
    }

    return (
        <div
            ref={containerRef}
            className="streaming-page-camera-feed-inner pos-rel overflow-hidden w-full h-full"
            style={{minHeight: 300}}
        >
            <ReactGridLayout
                className="streaming-page-camera-feed-item-container"
                
                width={width}
                layout={layout}
                gridConfig={gridConfig}
                dragConfig={{ enabled: true }}
                resizeConfig={{ enabled: true }}
                compactor={noCompactor}
                {...gridHandlers}
            >
                {sortedCameraIds.map((cameraId, position) => {
                    const cam = cameras.find(c => c.id === cameraId);
                    return (
                        <div
                            key={cameraId}
                            className="streaming-page-camera-feed-item overflow-hidden br-2"
                            style={{
                                border: isRecording && !isCalibrating
                                    ? "2px solid var(--color-danger)"
                                    : "2px solid transparent",
                                transition: "border 0.3s ease, box-shadow 0.3s ease",
                                ...(isRecording && !isCalibrating ? {animation: 'recordingBorderPulse 3s infinite ease-in-out'} : {}),
                            }}
                        >
                            <CameraViewWithOverlay cameraIndex={cam?.index ?? -1} cameraId={cameraId} isLoading={isLoading} isAutoApply={isAutoApply}
                                imageOnly={isCalibrating} color={colored[position].color}>
                                {isCalibrating && <CalibrationTile camera={colored[position]} />}
                            </CameraViewWithOverlay>
                        </div>
                    );
                })}
            </ReactGridLayout>
        </div>
    );
};
