import React, { useCallback, useState } from "react";
import ErrorBoundary from "@/components/common/ErrorBoundary";
import { Footer } from "@/components/ui-components/Footer";
import { CameraViewsGrid } from "@/components/camera-views/CameraViewsGrid";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { ThreeJsCanvas } from "@/components/viewport3d/ThreeJsCanvas";
import { SettingsOverlay } from "@/components/ui-components/SettingsOverlay";
import {useAppSelector} from '@/store';
import {selectLoadedCalibration} from '@/store/slices/calibration';

export type LayoutDirection = "vertical" | "horizontal";

// The 3D viewport may be dragged over the camera grid only down to this share;
// hide it with the 3D view setting to give the cameras the whole area.
const CAMERA_GRID_MIN_PCT = 40;

export interface CameraSettings {
  columns: number | null;
  show3dView: boolean;
  layoutDirection: LayoutDirection;
}

export const StreamingViewPage = () => {
  const calibration = useAppSelector(selectLoadedCalibration);
  const [resetKey, setResetKey] = useState<number>(0);
  const [rearrangeKey, setRearrangeKey] = useState<number>(0);
  const [settings, setSettings] = useState<CameraSettings>({
    columns: null,
    show3dView: true,
    layoutDirection: "horizontal",
  });

  const handleSettingsChange = useCallback(
    (partial: Partial<CameraSettings>) => {
      setSettings((prev) => ({ ...prev, ...partial }));
    },
    [],
  );

  const handleResetLayout = useCallback(() => {
    setResetKey((v) => v + 1);
  }, []);

  const isHorizontal = settings.layoutDirection === "horizontal";

  return (
    <React.Fragment>
      <div className="streaming-page p-1 flex flex-col pos-rel flex-1 h-full w-full">
        <SettingsOverlay
          settings={settings}
          onSettingsChange={handleSettingsChange}
          onResetLayout={handleResetLayout}
          onRearrange={() => setRearrangeKey((v) => v + 1)}
        />

        <div className="flex-1 overflow-hidden">
          {settings.show3dView ? (
            <PanelGroup
              key={`main-panels-${settings.layoutDirection}`}
              direction={settings.layoutDirection}
            >
              <Panel defaultSize={60} minSize={CAMERA_GRID_MIN_PCT}>
                <div className="streaming-page-camera-feed-container br-2 h-full overflow-y">
                  <ErrorBoundary>
                    <CameraViewsGrid
                      manualColumns={settings.columns}
                      resetKey={resetKey}
                      rearrangeKey={rearrangeKey}
                    />
                  </ErrorBoundary>
                </div>
              </Panel>

              <PanelResizeHandle
                className="resizable-component"
                style={{
                  width: "4px",
                  cursor: "col-resize",
                  backgroundColor: "var(--color-surface-active)",
                }}
              />

              <Panel defaultSize={40} minSize={10}>
                <div className="h-full 3d-viewport-master">
                  <ThreeJsCanvas calibration={calibration}/>
                </div>
              </Panel>
            </PanelGroup>
          ) : (
            <div className="h-full overflow-y">
              <ErrorBoundary>
                <CameraViewsGrid
                  manualColumns={settings.columns}
                  resetKey={resetKey}
                  rearrangeKey={rearrangeKey}
                />
              </ErrorBoundary>
            </div>
          )}
        </div>

        {/* <footer className="p-2 flex-shrink-0">
          <Footer />
        </footer> */}
      </div>
    </React.Fragment>
  );
};
