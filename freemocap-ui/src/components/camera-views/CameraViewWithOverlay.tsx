import React, { useState, useRef, useEffect } from "react";
import IconButton from "@/components/ui-components/IconButton";
import ToggleComponent from "@/components/ui-components/ToggleComponent";
import { Row } from "@/components/ui-components/Row";
import SegmentedControl from "@/components/ui-components/SegmentedControl";
import { ExposureControl, RecommendButton } from "@/components/camera-panel/ExposureControl";
import { useLockReason } from "@/components/camera-panel/useLockReason";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { selectCameraById } from "@/store/slices/cameras/cameras-selectors";
import {
  cameraDesiredConfigUpdated,
  autoApplyToggled,
} from "@/store/slices/cameras/cameras-slice";
import { applyCameraSettings } from "@/store/slices/cameras/cameras-thunks";
import {
  ROTATION_DEGREE_LABELS,
  ROTATION_OPTIONS,
  RotationValue,
} from "@/store/slices/cameras/cameras-types";
import { CameraView } from "./CameraView";

interface CameraViewWithOverlayProps {
  cameraIndex: number;
  cameraId: string;
  isAutoApply: boolean;
  /** Leave out the frame rates and the camera settings. */
  imageOnly?: boolean;
  color: string;
  children?: React.ReactNode;
}

export const CameraViewWithOverlay: React.FC<CameraViewWithOverlayProps> = ({
  cameraIndex,
  cameraId,
  isAutoApply,
  imageOnly = false,
  color,
  children,
}) => {
  const dispatch = useAppDispatch();
  const [showSettings, setShowSettings] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const camera = useAppSelector((state) => selectCameraById(state, cameraId));
  const desiredConfig = camera?.desiredConfig;
  const lock = useLockReason();

  useEffect(() => {
    if (!showSettings) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (
        overlayRef.current &&
        !overlayRef.current.contains(e.target as Node)
      ) {
        setShowSettings(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showSettings]);

  const rotation = (desiredConfig?.rotation as RotationValue) ?? -1;

  const handleApply = async () => {
    setIsApplying(true);
    try {
      await dispatch(applyCameraSettings()).unwrap();
    } catch {
      // error stored in redux state
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div className="pos-rel w-full h-full">
      <CameraView cameraIndex={cameraIndex} cameraId={cameraId} imageOnly={imageOnly} color={color}>{children}</CameraView>

      {/* Settings toggle button */}
      {!imageOnly && <div className="pos-abs top-6 right-6 z-10" ref={overlayRef}>
        <IconButton
          icon="settings-icon"
          className="icon icon-size-25"
          title={showSettings ? "Close settings" : "Open settings"}
          onClick={() => setShowSettings((prev) => !prev)}
          tooltip={true}
          tooltipPosition="pos-left"
          tooltipText="Camera settings"
        />

        {showSettings && (
          <div className="camera-settings-container contextual camera-overylay-settings pos-abs top-30 right-6 flex flex-col z-10 br-2 border-1 border-black elevated-sharp bg-dark p-1 gap-1">
            <fieldset disabled={lock !== undefined} title={lock} className="camera-settings-fields w-full flex flex-col right-0 p-2 gap-1 bg-middark br-1 z-1">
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
                  className={`segmented-control-sm bg-darkgray${lock !== undefined ? " disabled" : ""}`}
                />
              </Row>


              {camera && (
                <div className="camera-settings-exposure">
                  <Row label="Exposure">
                    <ExposureControl cameras={[camera]} who={`camera ${camera.index}`} hasWord />
                  </Row>
                  <RecommendButton cameras={[camera]} who={`camera ${camera.index}`} hasWord />
                </div>
              )}

              {/* Footer */}
              <div className="flex flex-col gap-1">
                <ToggleComponent
                  text="Auto-apply"
                  
                  isToggled={isAutoApply}
                  disabled={lock !== undefined}
                  onToggle={() => dispatch(autoApplyToggled())}
                />
                <button
                  className={`button sm br-1 secondary flex-1${isAutoApply || lock !== undefined ? " disabled" : ""}`}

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
            </fieldset>
          </div>
        )}
      </div>}
    </div>
  );
};
