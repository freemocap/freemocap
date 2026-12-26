import { useEffect, useMemo } from "react";
import { Matrix4 } from "three";
import type { SceneCalibration } from "@/store/slices/calibration/calibration-types";
import { useWorkerData } from "../WorkerDataContext";
import type { PlacedCamera } from "../helpers/calibration-view";
import { useReferenceTransform } from "../scene/ReferenceFrame";
import { useViewportState } from "../scene/ViewportStateContext";
import { CameraFigure } from "./CameraFigure";

function MocapCamera({ camera }: { camera: SceneCalibration["cameras"][number] }) {
    const placed = useMemo((): PlacedCamera => {
        const { index, image_size: [width, height], intrinsics: { fx, fy }, world_position, world_orientation } = camera;
        return {
            label: String(index ?? ''), position: world_position, orientation: world_orientation,
            halfView: [width / (2 * fx), height / (2 * fy)],
        };
    }, [camera]);
    return <CameraFigure camera={placed} color={camera.color} />;
}

export function MocapCameraRenderer() {
    const referenceTransform = useReferenceTransform();
    const { loadedCalibration: loaded } = useWorkerData();
    const { statsRef } = useViewportState();

    useEffect(() => {
        statsRef.current.cameras = loaded?.cameras.length ?? 0;
    }, [loaded, statsRef]);

    if (!loaded || loaded.cameras.length === 0) return null;

    return (
        <group matrix={referenceTransform ?? new Matrix4()} matrixAutoUpdate={false}>
        <group rotation={[0, 0, Math.PI / 2]}>
            {loaded.cameras.map((camera) => (
                <MocapCamera key={camera.id} camera={camera} />
            ))}
        </group>
        </group>
    );
}
