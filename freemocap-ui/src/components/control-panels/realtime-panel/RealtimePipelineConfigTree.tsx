import {HandCountInput} from '@/components/mocap-setup/hand-count-input';
import {PipelineSettingRows} from '@/components/mocap-setup/pipeline-setting-rows';
import {DlcModelSettings} from '@/components/mocap-setup/dlc-model-settings';
import NameDropdownSelector from "@/components/ui-components/NameDropdownSelector";
import {TemporalFilterControls} from './TemporalFilterControls';
import {useDetectorOptions, DETECTOR_OPTIONS, REALTIME_DETECTOR_OPTIONS} from '@/components/mocap-setup/detector-options';
import type {RealtimeDetectorType} from '@/store/slices/realtime/realtime-types';
import React, {useCallback} from "react";
import {RealtimePipelineStageTreeItem} from "./RealtimePipelineStageTreeItem";
import {PosthocFilterConfigPanel} from "@/components/control-panels/mocap-control-panel/PosthocFilterConfigPanel";
import {useMocap} from "@/hooks/useMocap";
import {useExecutionProviderOptions} from "@/hooks/useExecutionProviderOptions";
import {useRealtimePipelineSync} from "@/hooks/useRealtimePipelineSync";
import {DetectorType, ExecutionProviderName, MediapipeModelComplexity, RTMPOSE_MODELS} from "@/store/slices/mocap";
import {useAppDispatch, useAppSelector} from "@/store/hooks";
import {mocapTrackingPipelineChanged} from "@/store/slices/mocap";
import {pipelineConfigUpdated, resetSkeletonFitter} from "@/store/slices/realtime";
import ValueSelector from "@/components/ui-components/ValueSelector";
import {pipelineLabel} from "@/types/pipeline-selection";
import {selectLoadedCalibration} from "@/store/slices/calibration/calibration-slice";

export type PipelineContext = "realtime" | "posthoc";

interface PipelineConfigTreeProps {
    context: PipelineContext;
    // 2D Tracking stage toggles
    charucoEnabled: boolean;
    onCharucoToggle: (newValue: boolean) => void;
    skeletonEnabled: boolean;
    onSkeletonToggle: (newValue: boolean) => void;
    // 3D Reconstruction stage toggles
    triangulateEnabled: boolean;
    onTriangulateToggle: (newValue: boolean) => void;
    filterEnabled: boolean;
    onFilterToggle: (newValue: boolean) => void;
    rigidBodyEnabled: boolean;
    onRigidBodyToggle: (newValue: boolean) => void;
}

export const RealtimePipelineConfigTree: React.FC<PipelineConfigTreeProps> = ({
    context,
    charucoEnabled: requestedCharucoEnabled,
    onCharucoToggle,
    skeletonEnabled,
    onSkeletonToggle,
    triangulateEnabled,
    onTriangulateToggle,
    filterEnabled,
    onFilterToggle,
    rigidBodyEnabled,
    onRigidBodyToggle,
}) => {
    const detectorOptions = useDetectorOptions(context === 'realtime' ? REALTIME_DETECTOR_OPTIONS : DETECTOR_OPTIONS);
    const dispatch = useAppDispatch();

    // ── Realtime pipeline config (for context="realtime") ──────────────────────
    const pipelineConfig = useAppSelector(state => state.realtime.pipelineConfig);
    const trackingPipelines = useAppSelector(state => state.connection.trackingPipelines);
    const cameraNodeConfig = pipelineConfig.camera_node_config;
    const inferenceNodeConfig = pipelineConfig.skeleton_inference_node_config;

    // ── Posthoc (mocap slice) config (for context="posthoc") ──────────────────
    const {
        detectorType: posthocDetectorType,
        rtmPoseModelName,
        rtmPoseConfidenceThreshold,
        executionProvider: posthocExecutionProvider,
        setExecutionProvider: setPosthocExecutionProvider,
        mediapipeModelComplexity,
        mediapipeDetectionConfidence,
        mediapipePresenceConfidence,
        mediapipeTrackingConfidence,
        setDetectorType: setPosThocDetectorType,
        setRtmPoseModelName,
        setRtmPoseConfidenceThreshold,
        setMediapipeModelComplexity,
        setMediapipeDetectionConfidence,
        setMediapipePresenceConfidence,
        setMediapipeTrackingConfidence,
    } = useMocap();

    const {triggerRealtimeApply} = useRealtimePipelineSync();
    const calibration = useAppSelector(selectLoadedCalibration);

    // ── Active detector type unified across contexts ───────────────────────────
    const activeDetectorType: RealtimeDetectorType =
        context === "realtime"
            ? (cameraNodeConfig.detector_type ?? "rtmpose")
            : (posthocDetectorType ?? "rtmpose");

    const posthocPipeline = useAppSelector(state => state.mocap.config.trackingPipeline);
    const trackingPipeline = context === "realtime" ? cameraNodeConfig.tracking_pipeline : posthocPipeline;

    const charucoEnabled = activeDetectorType === "dlc" ? false : requestedCharucoEnabled;

    // ── Realtime camera node config updater ───────────────────────────────────
    const handleCameraNodeConfigUpdate = useCallback(
        (updates: Partial<typeof cameraNodeConfig>) => {
            dispatch(pipelineConfigUpdated({
                ...pipelineConfig,
                camera_node_config: { ...cameraNodeConfig, ...updates },
                skeleton_inference_node_config: updates.detector_type === 'rtmw_onnx_hands'
                    ? {...pipelineConfig.skeleton_inference_node_config, execution_provider: 'cuda'}
                    : pipelineConfig.skeleton_inference_node_config,
            }));
            triggerRealtimeApply();
        },
        [dispatch, pipelineConfig, cameraNodeConfig, triggerRealtimeApply]
    );

    const activeExecutionProvider: ExecutionProviderName | null =
        context === "realtime"
            ? (inferenceNodeConfig?.execution_provider ?? null)
            : (posthocExecutionProvider ?? null);

    const availableProviderOptions = useExecutionProviderOptions(activeExecutionProvider);
    const executionProviderOptions = activeDetectorType === 'rtmw_onnx_hands'
        ? availableProviderOptions.filter(({value}) => value === 'cpu' || value === 'cuda')
        : availableProviderOptions;

    const handleSetExecutionProvider = useCallback((provider: ExecutionProviderName | null) => {
        if (context === "realtime") {
            dispatch(pipelineConfigUpdated({
                ...pipelineConfig,
                skeleton_inference_node_config: { ...inferenceNodeConfig, execution_provider: provider },
            }));
            triggerRealtimeApply();
        } else {
            setPosthocExecutionProvider(provider);
        }
    }, [context, dispatch, pipelineConfig, inferenceNodeConfig, triggerRealtimeApply, setPosthocExecutionProvider]);

    const handleSetDetectorType = useCallback((type: RealtimeDetectorType) => {
        if (context === "realtime") {
            handleCameraNodeConfigUpdate({ detector_type: type });
        } else if (type !== 'rtmw_onnx_hands' && type !== 'mediapipe_hands') {
            setPosThocDetectorType(type);
        }
    }, [context, handleCameraNodeConfigUpdate, setPosThocDetectorType]);

    // ── 2D Tracking parent state ──────────────────────────────────────────────
    const tracking2dAllOn = activeDetectorType === "dlc" ? skeletonEnabled : charucoEnabled && skeletonEnabled;
    const tracking2dSomeOn = charucoEnabled || skeletonEnabled;
    const tracking2dIndeterminate = tracking2dSomeOn && !tracking2dAllOn;
    const tracking2dChecked = tracking2dAllOn;

    // ── 3D Reconstruction parent state ────────────────────────────────────────
    const recon3dAllOn = triangulateEnabled && filterEnabled && rigidBodyEnabled;
    const recon3dSomeOn = triangulateEnabled || filterEnabled || rigidBodyEnabled;
    const recon3dIndeterminate = recon3dSomeOn && !recon3dAllOn;
    const recon3dChecked = recon3dAllOn;

    const handleToggle2dTracking = (newValue: boolean) => {
        if (activeDetectorType !== "dlc") onCharucoToggle(newValue);
        onSkeletonToggle(newValue);
    };

    const handleToggle3dReconstruction = (newValue: boolean) => {
        onTriangulateToggle(newValue);
        onFilterToggle(newValue);
        onRigidBodyToggle(newValue);
    };

    const handleResetSkeletonFitter = useCallback(() => {
        dispatch(resetSkeletonFitter());
    }, [dispatch]);

    return (
        <div className="flex flex-col">
            {/* ── 2D Tracking ── */}
            <RealtimePipelineStageTreeItem
                itemId="2d-tracking"
                label="2D Tracking"
                checked={tracking2dChecked}
                indeterminate={tracking2dIndeterminate}
                onToggle={handleToggle2dTracking}

                summaryWhenCollapsed={
                    [charucoEnabled && "Charuco", skeletonEnabled && (activeDetectorType === "dlc" ? "Model keypoints" : "Skeleton")]
                        .filter(Boolean)
                        .join(" + ") || "Off"
                }
            >
                {/* Charuco */}
                {activeDetectorType !== "dlc" && <RealtimePipelineStageTreeItem
                    itemId="2d-charuco"
                    label="Charuco"
                    checked={charucoEnabled}
                    onToggle={onCharucoToggle}

                >
                    <div className="p-1 pl-4">
                        <p className="text sm text-gray">
                            Settings from `Post Processing::Capture Volume Calibration` section
                        </p>
                    </div>
                </RealtimePipelineStageTreeItem>}

                {/* Skeleton */}
                <RealtimePipelineStageTreeItem
                    itemId="2d-skeleton"
                    label={activeDetectorType === "dlc" ? "Model keypoints" : "Skeleton"}
                    checked={skeletonEnabled}
                    onToggle={onSkeletonToggle}
                    summaryWhenCollapsed={trackingPipeline ? pipelineLabel(trackingPipeline.pipeline, trackingPipelines) : activeDetectorType === "dlc" ? "DLC · 2D keypoints" : REALTIME_DETECTOR_OPTIONS.find(option => option.value === activeDetectorType)?.label}
                >
                    <div className="p-1 flex flex-col gap-1 pl-4" style={{borderLeft: '2px solid var(--color-border-secondary)'}}>

                        <PipelineSettingRows selection={trackingPipeline} context={context}
                            onChange={selection => context === "realtime"
                                // DLC runs only on the legacy tracker.
                                ? handleCameraNodeConfigUpdate({tracking_pipeline: selection, detector_type:
                                    selection && activeDetectorType === "dlc" ? "rtmpose" : activeDetectorType})
                                : dispatch(mocapTrackingPipelineChanged(selection))}/>

                        {trackingPipeline === null && <>
                        {/* Detector toggle */}
                        <div className="flex flex-row gap-1 items-center justify-content-space-between">
                            <span className="text-sm">Detector</span>
                            <div className="flex flex-row gap-1">
                                {detectorOptions.map(({value: type, label, disabledReason}) => (
                                    <button
                                        key={type}
                                        disabled={!!disabledReason} title={disabledReason}
                                        className={`button sm br-1 ${activeDetectorType === type ? "primary accent" : "quaternary"}`}
                                        onClick={() => handleSetDetectorType(type)}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {activeDetectorType === "dlc" && <DlcModelSettings context={context}/>}

                        {/* RTMPose settings */}
                        {(activeDetectorType === "rtmpose" || activeDetectorType === "rtmw_mediapipe_hands" || activeDetectorType === "rtmw_onnx_hands") && context === "posthoc" && (
                            <>
                                <p className="text-sm text-gray">
                                    133 keypoints (body, hands, face) via YOLOX person detection + RTMPose estimation.
                                </p>
                                <div className="flex flex-row gap-1 items-center justify-content-space-between">
                                    <span className="text-sm">Model</span>
                                    <div className="flex flex-row gap-1">
                                        {RTMPOSE_MODELS.map(({ label, value }) => (
                                            <button
                                                key={value}
                                                className={`button sm br-1 ${(rtmPoseModelName ?? "rtmw-x-l_256x192") === value ? "primary accent" : "quaternary"}`}
                                                onClick={() => setRtmPoseModelName(value)}
                                            >
                                                {label}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                                <div className="flex flex-row gap-1 items-center justify-content-space-between">
                                    <span className="text-sm">Confidence threshold</span>
                                    <ValueSelector
                                        value={rtmPoseConfidenceThreshold ?? 0.004}
                                        min={0} max={1} step={0.001} unit=""
                                        onChange={setRtmPoseConfidenceThreshold}
                                    />
                                </div>
                            </>
                        )}
                        {(activeDetectorType === "rtmpose" || activeDetectorType === "rtmw_mediapipe_hands" || activeDetectorType === "rtmw_onnx_hands") && context === "realtime" && (
                            <p className="text-sm text-gray">
                                133 keypoints (body, hands, face) via YOLOX + RTMPose. Uses GPU batched inference when available.
                            </p>
                        )}
                        {(activeDetectorType === "rtmpose" || activeDetectorType === "rtmw_mediapipe_hands" || activeDetectorType === "rtmw_onnx_hands") && (
                            <div className="flex flex-row gap-1 items-center justify-content-space-between flex-wrap pos-rel z-10">
                                <span className="text-sm">Execution Provider</span>
                                <NameDropdownSelector
                                    key={activeExecutionProvider ?? "auto"}
                                    DropdownclassName="z-111"
                                    options={executionProviderOptions.map(({label}) => label)}
                                    initialValue={executionProviderOptions.find(({value}) => value === activeExecutionProvider)?.label ?? "Auto"}
                                    onChange={(label) => handleSetExecutionProvider(
                                        executionProviderOptions.find((option) => option.label === label)?.value ?? null
                                    )}
                                />
                            </div>
                        )}

                        {activeDetectorType === 'mediapipe_hands' && <label>Hand count
                            <HandCountInput value={cameraNodeConfig.hand_count}
                                onChange={hand_count => handleCameraNodeConfigUpdate({hand_count})}/>
                        </label>}
                        {/* MediaPipe settings */}
                        {(activeDetectorType === "mediapipe_hands" || activeDetectorType === "mediapipe" || activeDetectorType === "rtmw_mediapipe_hands") && (
                            <>
                                <p className="text-sm text-gray">
                                    {activeDetectorType === "mediapipe_hands" ? "MediaPipe hands only." : activeDetectorType === "mediapipe" ? "MediaPipe body, hands and face." : "RTMW body and face with MediaPipe hands; these confidence settings apply to the hands."}
                                </p>
                                {activeDetectorType === "mediapipe" && <div className="flex flex-row gap-1 items-center justify-content-space-between">
                                    <span className="text-sm">Model size</span>
                                    <div className="flex flex-row gap-1">
                                        {(["lite", "full", "heavy"] as MediapipeModelComplexity[]).map((c) => {
                                            const activeComplexity = context === "realtime"
                                                ? (cameraNodeConfig.mediapipe_model_complexity ?? "lite")
                                                : (mediapipeModelComplexity ?? "heavy");
                                            return (
                                                <button
                                                    key={c}
                                                    className={`button sm br-1 ${activeComplexity === c ? "primary accent" : "quaternary"}`}
                                                    onClick={() => context === "realtime"
                                                        ? handleCameraNodeConfigUpdate({ mediapipe_model_complexity: c })
                                                        : setMediapipeModelComplexity(c)
                                                    }
                                                >
                                                    {c.charAt(0).toUpperCase() + c.slice(1)}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>}
                                <div className="flex flex-row gap-1 items-center justify-content-space-between">
                                    <span className="text-sm">Detection confidence</span>
                                    <ValueSelector
                                        value={context === "realtime"
                                            ? (cameraNodeConfig.mediapipe_detection_confidence ?? 0.5)
                                            : (mediapipeDetectionConfidence ?? 0.5)}
                                        min={0} max={1} step={0.05} unit=""
                                        onChange={(v) => context === "realtime"
                                            ? handleCameraNodeConfigUpdate({ mediapipe_detection_confidence: v })
                                            : setMediapipeDetectionConfidence(v)
                                        }
                                    />
                                </div>
                                <div className="flex flex-row gap-1 items-center justify-content-space-between">
                                    <span className="text-sm">Presence confidence</span>
                                    <ValueSelector
                                        value={context === "realtime"
                                            ? (cameraNodeConfig.mediapipe_presence_confidence ?? 0.5)
                                            : (mediapipePresenceConfidence ?? 0.5)}
                                        min={0} max={1} step={0.05} unit=""
                                        onChange={(v) => context === "realtime"
                                            ? handleCameraNodeConfigUpdate({ mediapipe_presence_confidence: v })
                                            : setMediapipePresenceConfidence(v)
                                        }
                                    />
                                </div>
                                <div className="flex flex-row gap-1 items-center justify-content-space-between">
                                    <span className="text-sm">Tracking confidence</span>
                                    <ValueSelector
                                        value={context === "realtime"
                                            ? (cameraNodeConfig.mediapipe_tracking_confidence ?? 0.5)
                                            : (mediapipeTrackingConfidence ?? 0.5)}
                                        min={0} max={1} step={0.05} unit=""
                                        onChange={(v) => context === "realtime"
                                            ? handleCameraNodeConfigUpdate({ mediapipe_tracking_confidence: v })
                                            : setMediapipeTrackingConfidence(v)
                                        }
                                    />
                                </div>
                            </>
                        )}
                        </>}
                    </div>
                </RealtimePipelineStageTreeItem>
            </RealtimePipelineStageTreeItem>

            {/* ── 3D Reconstruction ── */}
            {activeDetectorType !== "dlc" && <RealtimePipelineStageTreeItem
                itemId="3d-reconstruction"
                label="3D Reconstruction"
                checked={recon3dChecked}
                indeterminate={recon3dIndeterminate}
                onToggle={handleToggle3dReconstruction}

                summaryWhenCollapsed={
                    [triangulateEnabled && "Triangulate", filterEnabled && "Filter", rigidBodyEnabled && "Skeleton"]
                        .filter(Boolean)
                        .join(" + ") || "Off"
                }
            >
                {/* Triangulate */}
                <RealtimePipelineStageTreeItem
                    itemId="3d-triangulate"
                    label="Triangulate"
                    checked={triangulateEnabled}
                    onToggle={onTriangulateToggle}
                    summaryWhenCollapsed={calibration ? "Selected calibration" : "No calibration"}
                >
                    <div className="p-1 pl-4 flex flex-col gap-1" style={{borderLeft: '2px solid var(--color-border-secondary)'}}>
                        <p className="text-sm text-gray">
                            Calibration TOML used for 3D triangulation.
                            By default the most recent calibration is used automatically.
                        </p>
                        <div className="flex flex-col gap-1">
                            <span className="text-sm" style={{wordBreak: 'break-all', color: 'var(--color-text-secondary)'}}>
                                {calibration?.path ?? "No calibration selected"}
                            </span>
                        </div>
                    </div>
                </RealtimePipelineStageTreeItem>

                {/* Filter */}
                <RealtimePipelineStageTreeItem
                    itemId="3d-filter"
                    label="Filter"
                    checked={filterEnabled}
                    onToggle={onFilterToggle}

                    summaryWhenCollapsed={context === "realtime" ? "Smoothing and timed recovery" : "Butterworth low-pass"}
                >
                    <div className="p-1 pl-4" style={{borderLeft: '2px solid var(--color-border-secondary)'}}>
                        {context === "realtime" ? <TemporalFilterControls/> : <PosthocFilterConfigPanel/>}
                    </div>
                </RealtimePipelineStageTreeItem>

                {/* Skeleton (rigid body) */}
                <RealtimePipelineStageTreeItem
                    itemId="3d-skeleton"
                    label="Skeleton"
                    checked={rigidBodyEnabled}
                    onToggle={onRigidBodyToggle}

                >
                    <div className="p-1 pl-4 flex flex-col gap-1">
                        <p className="text sm text-gray">
                            Skeleton fitter holds each bone at the median length measured
                            over the last ~10s. Reset clears that window, so it re-fits from
                            anthropometric priors over the next few seconds.
                        </p>
                        <button
                            className="button sm"
                            onClick={handleResetSkeletonFitter}
                            title="Forget learned bone lengths and re-fit from scratch"
                        >
                            Reset Fitter
                        </button>
                    </div>
                </RealtimePipelineStageTreeItem>
            </RealtimePipelineStageTreeItem>}
        </div>
    );
};
