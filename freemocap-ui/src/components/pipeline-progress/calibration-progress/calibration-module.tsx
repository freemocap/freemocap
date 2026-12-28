import TooltipSurface from '@/components/ui-components/TooltipSurface';
import {RecordingCalibrationOptions} from '@/components/mocap-setup/RecordingCalibrationOptions';
import SettingRow from '@/components/common/settings-layout/setting-row';
import CalibrationAlignmentSettings from '@/components/mocap-setup/calibration-alignment-settings';
import {CalibrationBoardMode, CALIBRATION_SOLVER_LABELS} from "@/store/slices/calibration/calibration-types";
import {CalibrationHelp} from '@/components/calibration-mode/CalibrationHelp';
import React, { useCallback, useMemo, useRef, useState } from "react";
import SubactionHeader from "@/components/ui-components/SubactionHeader";
import IconButton from "@/components/ui-components/IconButton";
import DropdownButton from "@/components/ui-components/DropdownButton";
import CalibrationSettings from "./calibration-settings";
import ButtonSm from "@/components/ui-components/ButtonSm";
import ImportVideosModal from "@/components/control-panels/mocap-control-panel/ImportVideosModal";
import { useCalibration } from "@/hooks/useCalibration";
import { useElectronIPC, useServer } from "@/services";
import { useAppDispatch, useAppSelector } from "@/store";
import {
  calibrationAutoLoadDismissed,
  calibrationLoadedFromBundle,
  loadCalibrationToml,
  loadMostRecentCalibration,
  selectLoadedCalibration,
} from "@/store/slices/calibration";
import { openCalibrationMode } from "@/store/slices/calibration-mode";
import { selectIsLoading } from "@/store/slices/cameras/cameras-selectors";
import { getTimestampString } from "@/store/slices/recording/getTimestampString";
import "@/styles/calibration.css";


type CalibrationSource = "record" | "import-videos" | "import-toml";
type AppMode = "streaming" | "playback";

const SOURCE_ICONS: Record<CalibrationSource, string> = {
  record: "record-icon",
  "import-videos": "importVideos-icon",
  "import-toml": "tomlfile-icon",
};

interface CalibrationModuleProps {
  presentation?: 'panel' | 'settings';
  isCalibrated?: boolean;
  appMode?: AppMode;
}

const CalibrationModule = ({
  presentation = 'panel',
  isCalibrated: isCalibratedProp,
  appMode = 'playback',
}: CalibrationModuleProps) => {
  const dispatch = useAppDispatch();
  const { api, isElectron } = useElectronIPC();
  const { connectedCameraIds, isConnected, isFailed } = useServer();
  const loadedCalibration = useAppSelector(selectLoadedCalibration);
  const isCamerasLoading = useAppSelector(selectIsLoading);

  const {
    config,
    error,
    isLoading,
    setManualRecordingPath,
    calibrateSelectedRecording,
    clearError,
  } = useCalibration();

  const boardRow = useRef<HTMLDivElement>(null);
  const [showCalibrationSettings, setShowCalibrationSettings] = useState(false);
  const [calibrationSource, setCalibrationSource] =
    useState<CalibrationSource>("record");
  const [showImportVideosModal, setShowImportVideosModal] = useState(false);

  const alignment = <CalibrationAlignmentSettings disabled={isLoading}/>;
  // Collapsed at first so that it cannot crowd the rest of the sidebar.
  const advancedCalibrationControls = <details className="settings-disclosure"><summary>Alignment</summary>{alignment}</details>;

  const isCalibrated = isCalibratedProp ?? !!loadedCalibration;

  const [calibrationPathDir, calibrationPathFilename] = useMemo(() => {
    const path = loadedCalibration?.path ?? "";
    const splitIndex =
      path.lastIndexOf("/") !== -1
        ? path.lastIndexOf("/")
        : path.lastIndexOf("\\");
    if (splitIndex === -1) return ["", path];
    return [path.slice(0, splitIndex + 1), path.slice(splitIndex + 1)];
  }, [loadedCalibration?.path]);

  const charucoTags = [
    config.boardMode === CalibrationBoardMode.AUTO
      ? "AUTO"
      : `${config.charucoBoard.squares_x}x${config.charucoBoard.squares_y}`,
    `${config.charucoBoard.square_length_mm}mm`,
    CALIBRATION_SOLVER_LABELS[config.solverMethod],
  ];

  const handleToggleSettings = () => {
    setShowCalibrationSettings(!showCalibrationSettings);
  };

  const handleCloseSettings = () => {
    setShowCalibrationSettings(false);
  };

  const handleRecordAndCalibrate = useCallback(() => {
    setCalibrationSource("record");
    dispatch(calibrationAutoLoadDismissed(null));
    dispatch(openCalibrationMode());
  }, [dispatch]);

  const handleOpenImportVideos = useCallback(() => {
    setShowImportVideosModal(true);
  }, []);

  const handleVideosImported = useCallback(
    async (result: { recordingPath: string }) => {
      setCalibrationSource("import-videos");
      dispatch(calibrationAutoLoadDismissed(null));
      await setManualRecordingPath(result.recordingPath);
      calibrateSelectedRecording();
    },
    [dispatch, setManualRecordingPath, calibrateSelectedRecording],
  );

  const handleImportToml = useCallback(async () => {
    if (!isElectron || !api) return;
    const result: string | null = await api.fileSystem.selectTomlFile.mutate();
    if (result) {
      setCalibrationSource("import-toml");
      dispatch(calibrationAutoLoadDismissed(null));
      dispatch(loadCalibrationToml({ path: result, force: true }));
    }
  }, [api, isElectron, dispatch]);

  const handleClearCalibration = useCallback(() => {
    if (appMode === 'streaming') {
      dispatch(calibrationAutoLoadDismissed(null));
      void dispatch(loadMostRecentCalibration());
      return;
    }
    if (loadedCalibration) {
      dispatch(calibrationAutoLoadDismissed(loadedCalibration.path));
    }
    dispatch(calibrationLoadedFromBundle(null));
  }, [dispatch, loadedCalibration, appMode]);

  /**
   * Whether the "Record and Calibrate" option should appear in the dropdown.
   *
   * - Streaming mode: show "Record and Calibrate" (real-time recording is possible).
   * - Playback mode: hide "Record and Calibrate" (not applicable when playing back videos).
   */
  const shouldShowRecordAndCalibrate = appMode === "streaming";

  /**
   * Build the dropdown items for the calibration dropdown.
   * The dropdown itself is always visible, but the "Record and Calibrate" option
   * is conditionally hidden in playback mode.
   */
  const dropdownItems = (
    <div className="flex flex-col gap-1 calibrate-module-dropdown-list">
      {appMode === 'playback' && <RecordingCalibrationOptions/>}
      <ButtonSm
        iconClass="tomlfile-icon"
        text="Load most recent calibration TOML (default)"
        buttonType="secondary"
        className="full-width"
        onClick={() => {void dispatch(loadMostRecentCalibration());}}
        disabled={!isConnected || isLoading}
      />
      {/* 
        "Record and Calibrate" is only available in streaming mode.
        In playback mode, this option is hidden since recording doesn't make sense.
      */}
      {shouldShowRecordAndCalibrate && (
        <ButtonSm
          iconClass="record-icon"
          text="Record calibration videos"
          className="full-width"
          textClass="text-align-left"
          onClick={handleRecordAndCalibrate}
        />
      )}
      <ButtonSm
        iconClass="importVideos-icon"
        text="Import calibration videos"
        className="full-width"
        textClass="text-align-left"
        onClick={handleOpenImportVideos}
        disabled={!isElectron || isLoading}
      />
      <ButtonSm
        iconClass="tomlfile-icon"
        text="Load calibration TOML"
        className="full-width"
        textClass="text-align-left"
        onClick={handleImportToml}
        disabled={!isElectron || isLoading}
      />
    </div>
  );

  const calibrationDropdown = <DropdownButton
    dropdownClassName="calibration-source-menu"
    buttonProps={{text: 'Set up calibration', rightSideIcon: 'dropdown', iconClass: 'calibrate-icon',
      className: presentation === 'settings' ? 'button sm' : 'button sm min-w-full justify-center', buttonType: 'secondary'}}
    dropdownItems={dropdownItems}/>;

  const boardSettings = showCalibrationSettings && boardRow.current
    && <CalibrationSettings anchor={boardRow.current} onClose={handleCloseSettings} />;
  const importVideosModal = (
    <ImportVideosModal
      open={showImportVideosModal}
      onClose={() => setShowImportVideosModal(false)}
      onImported={handleVideosImported}
      defaultNameTag="imported_calibration"
    />
  );

  if (presentation === 'settings') {
    return <>
      {importVideosModal}
      {/* The message above the page lies behind the window with these settings. */}
      {error && <div className="toast-notification gap-4 error flex items-center justify-content-space-between elevated-sharp">
        <p className="text sm">{error}</p>
        <IconButton icon="close-icon" onClick={clearError} />
      </div>}
      <SettingRow label="Calibration source" info={{title: 'Calibration source',
        text: 'Load the latest calibration, choose a TOML file, or create a calibration from videos.'}}
        control={<>{calibrationDropdown}{loadedCalibration && <IconButton icon="cancelcalibrate-icon"
          onClick={handleClearCalibration} tooltip tooltipText={appMode === 'streaming' ? 'Use most recent calibration' : 'Clear calibration'}/>}</>}/>
      <SettingRow label="Board and solver" info={{title: 'Board and solver',
        text: 'Configure the ChArUco board dimensions, measured square size, and calibration solver. These settings apply when creating a calibration.'}}
        control={<div ref={boardRow}><ButtonSm text="Configure board…" iconClass="settings-icon" buttonType="secondary" onClick={handleToggleSettings}/></div>}/>
      {boardSettings}
      {alignment}
    </>;
  }

  // Calibrated
  if (isCalibrated) {
    return (
      <>
      {importVideosModal}
    
      <div
        data-onboarding="calibration:what-is-calibration"
        className="calibration-module-calibarted z-4 flex flex-col p-1 bg-middark br-1 pos-rel"
        style={{ minWidth: 0 }}
      >
        <div className="flex flex-row items-center">
          <div
            className="flex flex-row flex-1 justify-content-space-between items-center w-full"
            style={{ minWidth: 0 }}
          >
            <div
              className="flex flex-row items-center flex-1"
              style={{ minWidth: 0 }}
            >
              <div className="calibrate-icon-group flex flex-row items-center">
                <span className="icon calibrated-icon icon-size-20" />
                <SubactionHeader text="Capture volume"/>
                <p className="text md text-success p-1">Calibrated</p>
              </div>
              <div
                className="recording-path-preview tooltip-wrapper pos-rel flex flex-row items-center flex-1 p-1"
                style={{ minWidth: 0, overflow: "visible" }}
              >
                <p
                  className="text-gray text md text-nowrap text-align-left"
                  style={{ minWidth: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                >
                  {calibrationPathFilename || calibrationPathDir}
                </p>
                {loadedCalibration?.path && (
                  <TooltipSurface
                    className="tooltip-container elevated-sharp pos-bottom p-01 br-2 bg-dark"
                    style={{ minWidth: "auto", width: 270, maxWidth: "90vw" }}
                  >
                    <div className="tooltip-inner br-1 pl-2 pr-2 pt-1 pb-1 border-1 border-mid-black border-solid">
                      <p
                        className="text-white text md"
                        style={{
                          fontFamily: 'var(--font-mono)',
                          whiteSpace: "normal",
                          wordBreak: "break-all",
                        }}
                      >
                        {loadedCalibration.path}
                      </p>
                    </div>
                  </TooltipSurface>
                )}
              </div>
            </div>
            <div className="flex flex-row gap-1 items-center">
              <CalibrationHelp/>
            </div>
          </div>
        </div>
        <div className="groupe-2-action- flex flex-row pos-rel justify-content-space-between items-center gap-1">
          <div className="flex flex-row items-center how-it-was-made-group">
            <div className="how-it-was-made-inner-group pos-rel flex flex-row items-center">
              <span
                className={`icon ${SOURCE_ICONS[calibrationSource]} icon-size-20`}
              />
              <span className="icon snaptogrid-icon icon-size-20" />
            </div>
            <div className="charuco-group-on-it-was-adhjusted- charuco-settings-action-container flex flex-row items-center gap-1">
              {charucoTags.map((tag) => (
                <span
                  key={tag}
                  className="text-gray tag text-nowrap text md text-align-left"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>
          <IconButton
            icon="cancelcalibrate-icon"
            className="button sm"
            onClick={handleClearCalibration}
            tooltip
            tooltipText={appMode === 'streaming' ? 'Use most recent calibration' : 'Clear calibration'}
            tooltipPosition="pos-left"
          />
        </div>
        {calibrationDropdown}
        {advancedCalibrationControls}
      </div>
      </>
    );
  }

  // Not calibrated, not recording
  return (
    <>
    {importVideosModal}
    
    <div data-onboarding="calibration:what-is-calibration" className="calibration-module-idle  flex flex-col p-1 bg-middark br-2 pos-rel order-2 ">
      <div className="flex flex-row items-center">
        <div className="flex flex-row flex-1 justify-content-space-between items-center w-100">
          <SubactionHeader text="Capture volume" />
          <div className="flex flex-row pos-rel gap-1 items-center">
            <CalibrationHelp/>

          </div>
        </div>
      </div>
      <div
        ref={boardRow}
        className="button sm trigger-charuco-settings-flyout flex-wrap flex pos-rel p-1 br-1 flex-row items-center justify-content-space-between"
        onClick={handleToggleSettings}
      >
        <div className="group-1 flex flex-col items-start">
          <p className="text-gray text-nowrap text md text-align-left">
            Charuco board
          </p>
        </div>
        
        <div className="group-2 flex flex-row pos-rel items-center gap-1">
          <div className="group-2.1 charuco-settings-action-container flex flex-row items-center gap-1">
            {charucoTags.map((tag) => (
              <span
                key={tag}
                className="text-gray tag text-nowrap text md text-align-left"
              >
                {tag}
              </span>
            ))}
          </div>
          <div className="group-2.2 pos-rel flex flex-col items-center">
            <span className="icon settings-icon icon-size-20" />
          </div>
        </div>
      </div>
      {boardSettings}
      
     
        
      <div className="p-1 group-3 calibration-action-container flex flex-row items-center">
        {/* 
          The calibration dropdown is always visible.
          However, the "Record and Calibrate" option inside it is hidden in playback mode.
        */}
        {calibrationDropdown}
      </div>

      {advancedCalibrationControls}
    </div>
    </>
  );
};

export default CalibrationModule;




