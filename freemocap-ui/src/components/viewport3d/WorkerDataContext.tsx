/**
 * React context that exposes per-scene configuration to renderer components
 * running inside the viewport3d Web Worker.
 *
 * Renderers call `useWorkerData()` instead of `useServer()` + `useAppSelector()`
 * so they work transparently whether they run on the main thread (future) or in
 * a worker (current). The provider subscribes to `workerDataStore` and promotes
 * low-frequency config changes into React state so components re-render only when
 * schemas / calibration actually change — not on every keyframe.
 *
 * Visibility is handled separately: `WorkerVisibilitySync` listens to the store
 * and forwards visibility changes into the nearest `ViewportStateProvider`.
 */

import React, {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useState,
    useSyncExternalStore,
} from "react";
import type {
    CalibrationConfig,
    SceneCalibration,
} from "@/store/slices/calibration/calibration-types";
import type { CalibrationView } from "./helpers/calibration-view";
import { workerDataStore } from "./WorkerDataStore";
import { useViewportState } from "./scene/ViewportStateContext";

export interface WorkerDataContextValue {
    calibrationConfig: CalibrationConfig;
    loadedCalibration: SceneCalibration | null;
}

const WorkerDataContext = createContext<WorkerDataContextValue | null>(null);

export function WorkerDataProvider({ children }: { children: React.ReactNode }) {
    const [loadedCalibration, setLoadedCalibration] = useState<SceneCalibration | null>(
        workerDataStore.getCalibration,
    );
    const [calibrationConfig, setCalibrationConfig] = useState<CalibrationConfig>(
        workerDataStore.getCalibrationConfig,
    );

    useEffect(() => {
        const unsubs = [
            workerDataStore.subscribeToCalibration(setLoadedCalibration),
            workerDataStore.subscribeToCalibrationConfig(setCalibrationConfig),
        ];
        return () => unsubs.forEach((fn) => fn());
    }, []);

    const value = useMemo<WorkerDataContextValue>(
        () => ({
            calibrationConfig,
            loadedCalibration,
        }),
        [calibrationConfig, loadedCalibration],
    );

    return (
        <WorkerDataContext.Provider value={value}>
            {children}
        </WorkerDataContext.Provider>
    );
}

export function useWorkerData(): WorkerDataContextValue {
    const ctx = useContext(WorkerDataContext);
    if (!ctx) throw new Error("useWorkerData must be used within WorkerDataProvider");
    return ctx;
}

/** Set while the calibration view is open. */
export function useCalibrationView(): CalibrationView | null {
    return useSyncExternalStore(workerDataStore.subscribeToCalibrationView, workerDataStore.getCalibrationView);
}

// WorkerVisibilitySync — bridge store visibility into ViewportStateContext
// Must be rendered inside both WorkerDataProvider and ViewportStateProvider.

export function WorkerVisibilitySync() {
    const { setVisibility } = useViewportState();

    useEffect(() => {
        // Immediately apply whatever visibility the main thread already sent.
        setVisibility(workerDataStore.getVisibility());
        return workerDataStore.subscribeToVisibility(setVisibility);
    }, [setVisibility]);

    return null;
}

