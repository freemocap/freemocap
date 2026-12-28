import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ImperativePanelHandle,
  Panel,
  PanelGroup,
  PanelResizeHandle,
} from "react-resizable-panels";
import { SidePanelContent } from "@/layout/content/SidePanelContent";
import BottomPanelContent from "@/layout/content/BottomPanelContent";
import { useMenuActions } from "@/hooks/useMenuActions";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { RecordingCompleteDialog } from "@/components/control-panels/recording-info-panel/RecordingCompleteDialog";
import { OperationErrorBanner } from "@/components/common/OperationErrorBanner";
import { MainNavTabs } from "@/components/ui-components/MainNavTabs";
import { useNavigate } from "react-router-dom";
import { CalibrationSidebar } from "@/components/calibration-mode/CalibrationSidebar";
import { CalibrationTitleBar } from "@/components/calibration-mode/CalibrationTitleBar";
import { useAppSelector } from "@/store";
import { selectCalibrationModeOpen } from "@/store/slices/calibration-mode";

// The camera views are the primary content: the sidebar and the console may grow
// to at most these shares of the window, so they can never squeeze the views away.
const SIDEBAR_MAX_PCT = 40;
// Narrower than this the calibration tables no longer fit.
const CALIBRATION_SIDEBAR_MIN_PCT = 20;
const CONSOLE_MAX_PCT = 50;

export const BasePanelLayout = ({
  children,
  onOpenWelcome,
}: {
  children?: React.ReactNode;
  onOpenWelcome?: () => void;
}) => {
  const leftPanelRef = useRef<ImperativePanelHandle>(null);
  const bottomPanelRef = useRef<ImperativePanelHandle>(null);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isBottomCollapsed, setIsBottomCollapsed] = useState(true);
  const isCalibrating = useAppSelector(selectCalibrationModeOpen);
  const navigate = useNavigate();

  // Calibrating takes the live view and the whole sidebar, wherever the user was.
  useEffect(() => {
    if (!isCalibrating) return;
    document.documentElement.setAttribute("data-calibration", "");
    leftPanelRef.current?.expand();
    navigate("/streaming");
    return () => document.documentElement.removeAttribute("data-calibration");
  }, [isCalibrating, navigate]);

  useEffect(() => {
    bottomPanelRef.current?.collapse();
  }, []);

  const handleToggleCollapse = useCallback(() => {
    const panel = leftPanelRef.current;
    if (!panel || isCalibrating) return;
    if (panel.isCollapsed()) {
      panel.expand();
    } else {
      panel.collapse();
    }
  }, [isCalibrating]);

  const handlePanelCollapse = useCallback(() => setIsCollapsed(true), []);
  const handlePanelExpand = useCallback(() => setIsCollapsed(false), []);
  const handleBottomPanelCollapse = useCallback(
    () => setIsBottomCollapsed(true),
    [],
  );
  const handleBottomPanelExpand = useCallback(
    () => setIsBottomCollapsed(false),
    [],
  );

  useMenuActions({ onToggleSidebar: handleToggleCollapse });
  useKeyboardShortcuts();

  return (
    <div
      className="main-app-container flex flex-col"
      style={{ height: "100vh" }}
    >
      {isCalibrating && <CalibrationTitleBar />}
      <PanelGroup className="app-container flex-1" direction="vertical">
        {/* Top section (horizontal panels) */}
        <Panel className="app-container-inner" defaultSize={87} minSize={100 - CONSOLE_MAX_PCT}>
          <PanelGroup
            className="pos-rel app-container-sub pr-1 pl-1 pt-1 pb-0"
            direction="horizontal"
            style={{ direction: "ltr" }}
          >
            <Panel
              className="left-side-panel p-1 action-container bg-darkgray br-2 border-mid-black border-1"
              ref={leftPanelRef}
              collapsible={!isCalibrating}
              defaultSize={24}
              minSize={isCalibrating ? CALIBRATION_SIDEBAR_MIN_PCT : 10}
              maxSize={SIDEBAR_MAX_PCT}
              collapsedSize={3}
              onCollapse={handlePanelCollapse}
              onExpand={handlePanelExpand}
            >
              {isCalibrating ? <CalibrationSidebar /> : <SidePanelContent
                isCollapsed={isCollapsed}
                onToggleCollapse={handleToggleCollapse}
                onOpenWelcome={onOpenWelcome}
              />}
            </Panel>
            <PanelResizeHandle
              className="resizable-component"
              style={{
                width: "4px",
                cursor: "col-resize",
                backgroundColor: "var(--color-surface-active)",
              }}
            />
            <Panel className="right-side-panel" defaultSize={76} minSize={100 - SIDEBAR_MAX_PCT}>
              <div className="flex flex-col h-full pos-rel bg-darkgray br-2">
                {!isCalibrating && <MainNavTabs />}
                <div className={`flex-1 min-h-0 flex flex-col ${isCalibrating ? "" : "mt-45"}`}>
                  <OperationErrorBanner />
                  <div className="flex-1 min-h-0">{children}</div>
                </div>
              </div>
              <RecordingCompleteDialog />
            </Panel>
          </PanelGroup>
        </Panel>

        <PanelResizeHandle
          className="resizable-component"
          style={{
            height: "4px",
            cursor: "row-resize",
            backgroundColor: "var(--color-surface-active)",
          }}
        />

        <Panel
          className="console-area pr-1 pl-1 pb-1"
          ref={bottomPanelRef}
          collapsible
          defaultSize={13}
          minSize={10}
          maxSize={CONSOLE_MAX_PCT}
          collapsedSize={4}
          onCollapse={handleBottomPanelCollapse}
          onExpand={handleBottomPanelExpand}
        >
          <BottomPanelContent isCollapsed={isBottomCollapsed} onExpand={() => bottomPanelRef.current?.expand()} />
        </Panel>
      </PanelGroup>
    </div>
  );
};
