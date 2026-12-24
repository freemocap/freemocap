import React, { useState, useRef, useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { IS_MAC } from "@/utils/platform";
import IconButton from "@/components/ui-components/IconButton";
import ToggleComponent from "@/components/ui-components/ToggleComponent";
import { Row } from "@/components/ui-components/Row";
import SegmentedControl from "@/components/ui-components/SegmentedControl";
import ExposureValueSelector from "@/components/control-panels/camera-config-panel/ExposureValueSelector";
import NameDropdownSelector from "@/components/ui-components/NameDropdownSelector";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { selectCameraById } from "@/store/slices/cameras/cameras-selectors";
import {
  cameraDesiredConfigUpdated,
  autoApplyToggled,
} from "@/store/slices/cameras/cameras-slice";
import { camerasConnectOrUpdate } from "@/store/slices/cameras/cameras-thunks";
import {
  AUTOMATIC_EXPOSURE_ONLY,
  ROTATION_DEGREE_LABELS,
  ROTATION_OPTIONS,
  RotationValue,
} from "@/store/slices/cameras/cameras-types";
import { CameraView } from "./CameraView";

interface CameraViewWithOverlayProps {
  cameraIndex: number;
  cameraId: string;
  isLoading: boolean;
  isAutoApply: boolean;
}

export const CameraViewWithOverlay: React.FC<CameraViewWithOverlayProps> = ({
  cameraIndex,
  cameraId,
  isLoading,
  isAutoApply,
}) => {
  const dispatch = useAppDispatch();
  const [showSettings, setShowSettings] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const camera = useAppSelector((state) => selectCameraById(state, cameraId));
  const desiredConfig = camera?.desiredConfig;

  useEffect(() => {
    if (!showSettings) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (
        overlayRef.current &&
        !overlayRef.current.contains(e.target as Node) &&
        !settingsRef.current?.contains(e.target as Node)
      ) {
        setShowSettings(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showSettings]);

  // Tiles can be narrower than the settings, and they clip what is inside them. Outside the tile
  // the settings also stay under the pointer when rotating moves the tiles.
  useLayoutEffect(() => {
    const panel = settingsRef.current;
    const button = overlayRef.current?.getBoundingClientRect();
    if (!IS_MAC || !showSettings || !panel || !button) return;
    const { width, height } = panel.getBoundingClientRect();
    const clamp = (value: number, size: number, available: number) =>
      Math.max(8, Math.min(value, available - size - 8));
    panel.style.left = `${clamp(button.right - width, width, window.innerWidth)}px`;
    panel.style.top = `${clamp(button.bottom + 4, height, window.innerHeight)}px`;
  }, [showSettings]);

  const rotation = (desiredConfig?.rotation as RotationValue) ?? -1;
  const exposure = desiredConfig?.exposure ?? -7;
  const exposureMode = desiredConfig?.exposure_mode ?? "MANUAL";

  const EXPOSURE_MODE_LABELS = { AUTO: "Auto", MANUAL: "Custom" };
  const EXPOSURE_MODE_OPTIONS = Object.values(EXPOSURE_MODE_LABELS);

  const automaticExposureOnly = camera?.deviceInfo.manualExposure === false;

  const handleExposureModeChange = (label: string) => {
    const modeMap: Record<string, "AUTO" | "MANUAL"> = {
      Auto: "AUTO",
      Custom: "MANUAL",
    };
    dispatch(
      cameraDesiredConfigUpdated({
        cameraId,
        config: { exposure_mode: modeMap[label] ?? "MANUAL" },
      }),
    );
  };

  const handleExposureValueChange = (value: number) => {
    dispatch(
      cameraDesiredConfigUpdated({
        cameraId,
        config: { exposure: value, exposure_mode: "MANUAL" },
      }),
    );
  };

  const handleApply = async () => {
    setIsApplying(true);
    try {
      await dispatch(camerasConnectOrUpdate()).unwrap();
    } catch {
      // error stored in redux state
    } finally {
      setIsApplying(false);
    }
  };

  const inPlace = (settings: React.ReactElement) =>
    IS_MAC ? createPortal(settings, document.body) : settings;

  return (
    <div className="pos-rel w-full h-full">
      <CameraView cameraIndex={cameraIndex} cameraId={cameraId} maxWidth />

      {/* Settings toggle button */}
      <div className="pos-abs top-6 right-6 z-10" ref={overlayRef}
        // The picture reaches the tile's edge, so the icon needs its own background.
        style={IS_MAC ? { backgroundColor: "rgba(0, 0, 0, 0.6)", borderRadius: 4 } : undefined}>
        <IconButton
          icon="settings-icon"
          className="icon icon-size-25"
          title={showSettings ? "Close settings" : "Open settings"}
          onClick={() => setShowSettings((prev) => !prev)}
          tooltip={true}
          tooltipPosition="pos-left"
          tooltipText="Camera settings"
        />

        {showSettings && inPlace(
          <div
            ref={settingsRef}
            className={`camera-settings-container contextual camera-overylay-settings ${IS_MAC ? "pos-fixed" : "pos-abs top-30 right-6 z-10"} flex flex-col br-2 border-1 border-black elevated-sharp bg-dark p-1 gap-1`}
            style={IS_MAC ? { zIndex: 999 } : undefined}
          >
            <div className="w-full flex flex-col right-0 p-2 gap-1 bg-middark br-1 z-1">
              {/* Header */}
              <div className="subaction-header-container justify-content-space-between gap-1 br-1 flex items-center h-25 p-1">
                <p className="text-nowrap text-left bg-md text-darkgray">
                  Camera settings
                </p>
              </div>

              {/* Rotate */}
              <Row label="Rotate">
                <SegmentedControl
                  options={ROTATION_OPTIONS.map((o: RotationValue) => ({
                    label: ROTATION_DEGREE_LABELS[o],
                    value: String(o),
                  }))}
                  value={String(rotation)}
                  onChange={(v) => {
                    dispatch(
                      cameraDesiredConfigUpdated({
                        cameraId,
                        config: { rotation: Number(v) as RotationValue },
                      }),
                    );
                  }}
                  size="sm"
                  className="segmented-control-sm bg-darkgray"
                />
              </Row>


              {/* Exposure mode dropdown */}
              <div className="flex p-1 flex-row gap-1 items-center justify-content-space-between">
                <span className="text-sm">Exposure Mode</span>
                <NameDropdownSelector
                  key={exposureMode}
                  options={EXPOSURE_MODE_OPTIONS}
                  disabledOptions={automaticExposureOnly ? [EXPOSURE_MODE_LABELS.MANUAL] : []}
                  disabledReason={AUTOMATIC_EXPOSURE_ONLY}
                  initialValue={EXPOSURE_MODE_LABELS[exposureMode as "AUTO" | "MANUAL"]}
                  onChange={handleExposureModeChange}
                />
              </div>

              {automaticExposureOnly && <p className="text sm text-gray p-1">{AUTOMATIC_EXPOSURE_ONLY}</p>}

              {/* Exposure value — only when manual */}
              {exposureMode === "MANUAL" && !automaticExposureOnly && (
                <div className="manual-exposure-group flex flex-row gap-1  p-1 justify-content-space-between">
                  <div className="flex flex-row items-center gap-1">
                    <span className="icon subcat-icon icon-size-20" />
                    <p className="text bg">Exposure</p>
                  </div>

                  <ExposureValueSelector
                    value={exposure}
                    onChange={handleExposureValueChange}
                    disabled={isLoading}
                  />
                </div>
              )}

          

              {/* Footer */}
              <div className="flex flex-col gap-1">
                <ToggleComponent
                  text="Auto-apply"
                  
                  isToggled={isAutoApply}
                  onToggle={() => dispatch(autoApplyToggled())}
                />
                <button
                  className={`button sm br-1 secondary flex-1${isAutoApply ? " disabled" : ""}`}

                  onClick={handleApply}
                  disabled={isApplying || isAutoApply}
                  title="Apply changes to camera"
                >
                  <p
                    className="text md text-white"
                    
                  >
                    {isApplying ? "Applying..." : "Apply"}
                  </p>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
