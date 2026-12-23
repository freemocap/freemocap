import AnchoredInfo from '@/components/ui-components/AnchoredInfo';
import CalibrationPicker from './calibration-picker';
import SettingRow from '@/components/common/settings-layout/setting-row';
import CalibrationAlignmentSettings from '@/components/mocap-setup/calibration-alignment-settings';
import {CalibrationBoardMode, CALIBRATION_SOLVER_LABELS} from "@/store/slices/calibration/calibration-types";
import { useCallback, useState, useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import SubactionHeader from "@/components/ui-components/SubactionHeader";
import IconButton from "@/components/ui-components/IconButton";
import CalibrationSettings from "./calibration-settings";
import {useCalibrationTomlLoader} from '@/components/viewport3d/hooks/useCalibrationTomlLoader';
import CalibrationReferenceFrame from './calibration-reference-frame';
import ButtonSm from "@/components/ui-components/ButtonSm";
import ImportVideosModal from "@/components/control-panels/mocap-control-panel/ImportVideosModal";
import charucoBoardImage from "@/assets/images/charuco_board.webp";
import { useCalibration } from "@/hooks/useCalibration";
import { useElectronIPC } from "@/services";
import { useAppDispatch, useAppSelector } from "@/store";
import {
  calibrationAutoLoadDismissed,
  selectLoadedCalibration,
} from "@/store/slices/calibration";
import { selectPipelineError } from "@/store/slices/realtime";
import { EXTERNAL_URLS } from "@/constants/external-urls";
import "@/styles/calibration.css";


type AppMode = "streaming" | "playback";

interface CalibrationModuleProps {
  presentation?: 'panel' | 'settings';
  isCalibrated?: boolean;
  /**
   * Optionally override the app mode detection.
   * When provided, this takes precedence over route-based mode detection.
   */
  appModeOverride?: "streaming" | "playback";
}

const CalibrationModule = ({
  presentation = 'panel',
  isCalibrated: isCalibratedProp,
  appModeOverride,
}: CalibrationModuleProps) => {
  const dispatch = useAppDispatch();
  const { isElectron } = useElectronIPC();
  const loadedCalibration = useAppSelector(selectLoadedCalibration);

  const {
    config,
    error,
    isLoading,
    isRecording,
    setManualRecordingPath,
    dispatchStartCalibrationRecording,
    dispatchStopCalibrationRecording,
    calibrateSelectedRecording,
    clearError,
  } = useCalibration();

  const [showCalibrationSettings, setShowCalibrationSettings] = useState(false);
  const isStopping = isRecording && isLoading;
  const [recordingStartTime, setRecordingStartTime] = useState<number | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [showImportVideosModal, setShowImportVideosModal] = useState(false);

  const location = useLocation();
  const appMode: AppMode = appModeOverride ?? (location.pathname === "/playback" ? "playback" : "streaming");
  useCalibrationTomlLoader(appMode === 'streaming' && appModeOverride === undefined);
  const showsReferenceFrame = appMode === 'streaming' && presentation === 'panel' && appModeOverride === undefined;
  const alignmentSettings = <CalibrationAlignmentSettings disabled={isLoading || isRecording}/>;
  const referenceFrame = showsReferenceFrame
    ? <CalibrationReferenceFrame calibrationPath={loadedCalibration?.path ?? null}/>
    : null;

  // In the sidebar these advanced controls start collapsed so they cannot crowd the
  // camera list. Realtime pipeline errors are only shown inside them, so open on error,
  // including when the end of a recording remounts the disclosure.
  const pipelineError = useAppSelector(selectPipelineError);
  const advancedDisclosureRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (pipelineError && advancedDisclosureRef.current) advancedDisclosureRef.current.open = true;
  }, [pipelineError, isRecording]);
  const panelTitle = appModeOverride === undefined ? 'Capture volume' : 'Calibration';

  // Cycling calibration messages during recording
  const calibrationMessages = [
    "Hold up the calibration board",
    "Check all cameras have a clear view",
    "Recording in progress",
  ];
  const [messageIndex, setMessageIndex] = useState(0);

  useEffect(() => {
    if (!isRecording) {
      setMessageIndex(0);
      setRecordingStartTime(null);
      return;
    }
    const interval = setInterval(() => {
      setMessageIndex((prev) => (prev + 1) % calibrationMessages.length);
    }, 3000);
    return () => clearInterval(interval);
  }, [isRecording, calibrationMessages.length]);

  // Track recording start time for timestamp
  useEffect(() => {
    if (isRecording && !recordingStartTime) {
      setRecordingStartTime(Date.now());
      setElapsedSeconds(0);
    }
    if (!isRecording) {
      setRecordingStartTime(null);
      setElapsedSeconds(0);
    }
  }, [isRecording]);

  // Update elapsed time every second during recording
  useEffect(() => {
    if (!isRecording) return;
    
    const interval = setInterval(() => {
      if (recordingStartTime) {
        const currentElapsed = Math.floor((Date.now() - recordingStartTime) / 1000);
        setElapsedSeconds(currentElapsed);
      }
    }, 1000);
    
    return () => clearInterval(interval);
  }, [isRecording, recordingStartTime]);

  // Format elapsed time as MM:SS
  const formatElapsedTime = (totalSeconds: number): string => {
    const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
    const seconds = (totalSeconds % 60).toString().padStart(2, '0');
    return `${minutes}:${seconds}`;
  };


  const isCalibrated = isCalibratedProp ?? !!loadedCalibration;

  const charucoTags = [
    config.boardMode === CalibrationBoardMode.AUTO
      ? "Auto"
      : `${config.charucoBoard.squares_x}x${config.charucoBoard.squares_y}`,
    `${config.charucoBoard.square_length_mm} mm`,
    CALIBRATION_SOLVER_LABELS[config.solverMethod],
  ];

  const handleOpenSettings = () => {
    setShowCalibrationSettings(true);
  };

  const handleCloseSettings = () => {
    setShowCalibrationSettings(false);
  };

  const handleRecordAndCalibrate = useCallback(() => {
    dispatch(calibrationAutoLoadDismissed(null));
    dispatchStartCalibrationRecording();
  }, [dispatch, dispatchStartCalibrationRecording]);

  const handleOpenImportVideos = useCallback(() => {
    setShowImportVideosModal(true);
  }, []);

  const handleVideosImported = useCallback(
    async (result: { recordingPath: string }) => {
      dispatch(calibrationAutoLoadDismissed(null));
      await setManualRecordingPath(result.recordingPath);
      calibrateSelectedRecording();
    },
    [dispatch, setManualRecordingPath, calibrateSelectedRecording],
  );

  const calibrationPicker = <CalibrationPicker isPlayback={appMode === 'playback'} disabled={isLoading}/>;

  const createButtons = <div className="calibration-panel-actions">
    {appMode === 'streaming' && <ButtonSm iconClass="record-icon" text="Record" buttonType="secondary"
      className="calibration-panel-button" onClick={handleRecordAndCalibrate}/>}
    <ButtonSm iconClass="importVideos-icon" text="From videos…" buttonType="secondary"
      className="calibration-panel-button" onClick={handleOpenImportVideos} disabled={!isElectron || isLoading}/>
  </div>;

  const errorBanner = error && (
    <div className="toast-notification gap-4 error flex items-center justify-content-space-between elevated-sharp">
      <p className="text sm">{error}</p>
      <IconButton icon="close-icon" onClick={clearError} />
    </div>
  );

  const calibrationHelp = <AnchoredInfo title="How to calibrate" text="Print a ChArUco board and enter its measured square size. Show it to every camera while recording; move and rotate it through the capture volume."
    imageSrc={charucoBoardImage} link={{label: 'Download ChArUco board', url: EXTERNAL_URLS.CALIBRATION_GUIDE}}
    secondLink={{label: 'Purchase ChArUco board', url: EXTERNAL_URLS.CHARUCO_BOARD_SHOP}}/>;
  const importVideosModal = (
    <ImportVideosModal
      open={showImportVideosModal}
      onClose={() => setShowImportVideosModal(false)}
      onImported={handleVideosImported}
      defaultNameTag="imported_calibration"
    />
  );

  // Recording in progress
  if (isRecording) {
    return (
      <>
      {importVideosModal}
    
      <div data-onboarding="calibration:what-is-calibration" className="calibration-module-recording flex flex-col p-1 bg-middark br-2 pos-rel gap-1 min-w-0 w-full">
        <SubactionHeader text={panelTitle}/>
        {errorBanner}
        <div className="flex flex-row items-center min-w-0 w-full">
          <div className="flex flex-col flex-1 justify-content-space-between items-center min-w-0 w-full">
            <div className="flex flex-row flex-1 justify-content-space-between items-center w-full">
              <div className="flex flex-row  gap-1 items-center min-w-0 w-full text-nowrap">
                <span className="icon icon-size-20 calibrating-icon"></span>
                <SubactionHeader
                  className="text-white calibration-header-shimmer text-nowrap"
                  text={isStopping ? "Stopping..." : calibrationMessages[messageIndex]}
                />
              </div>

              <div className="flex flex-row items-center gap-2">
                {/* TODO: recordingProgress doesn't update during recording, fix and re-enable
                <span className="text md text-gray p-1">
                  {recordingProgress.toFixed(0)}%
                </span>
                */}
                {calibrationHelp}
              </div>
            </div>
            {/* TODO: recordingProgress doesn't update during recording, fix and re-enable
            <div className="calibration-progress-columns w-full overflow-hidden br-1 flex items-end">
              {Array.from({ length: 26 }).map((_, index) => {
                const isActive = (index / 26) * 100 <= recordingProgress;
                return (
                  <div key={index} className={isActive ? "is-active" : ""} />
                );
              })}
            </div>
            */}
          </div>
        </div>
        <div className="charuco-settings-action-container while-recording flex flex-row items-center gap-1">
          {charucoTags.map((tag) => (
            <span
              key={tag}
              className="text-gray tag text-nowrap text md text-align-left"
            >
              {tag}
            </span>
          ))}
        </div>
  
        <div className="stop-calibration flex flex-row flex-1 justify-content-space-between items-center w-full">
          <ButtonSm
            iconClass=""
            text={
              isStopping 
                ? "Stopping..." 
                : recordingStartTime 
                  ? `Stop Recording & Calibrate ${formatElapsedTime(elapsedSeconds)}` 
                  : "Stop Recording & Calibrate"
            }
            className="accent button min-w-full full-width-text-center"
            onClick={() => {
              dispatchStopCalibrationRecording();
            }}
            tooltip={true}
            tooltipText="Stop Recording & Calibrate"
            tooltipPosition="pos-top"
          />
        </div>
      </div>
      </>
    );
  }

  if (presentation === 'settings') {
    return <>
      {importVideosModal}
      {errorBanner}
      <SettingRow label="Calibration" info={{title: 'Calibration',
        text: 'Choose which calibration to use: the most recent one or a calibration file.'}}
        control={calibrationPicker}/>
      <SettingRow label="New calibration" info={{title: 'New calibration',
        text: 'Create a calibration by recording a ChArUco board or from existing videos of one.'}}
        control={createButtons}/>
      <SettingRow label="Board and solver" info={{title: 'Board and solver',
        text: 'Configure the ChArUco board dimensions, measured square size, and calibration solver. These settings apply when creating a calibration.'}}
        control={<ButtonSm text="Configure board…" iconClass="settings-icon" buttonType="secondary" onClick={handleOpenSettings}/>}/>
      {showCalibrationSettings && <CalibrationSettings onClose={handleCloseSettings}/>}
      {alignmentSettings}
      {referenceFrame}
    </>;
  }

  return (
    <>
      {importVideosModal}
      <div data-onboarding="calibration:what-is-calibration" className="calibration-panel z-4 p-1 bg-middark br-2 pos-rel">
        {errorBanner}
        <div className="calibration-panel-header">
          <span className="calibration-panel-title">{panelTitle}</span>
          <span className={isCalibrated ? 'text-success' : 'calibration-panel-muted'}>
            {isCalibrated ? 'Calibrated' : 'Not calibrated'}
          </span>
          {calibrationHelp}
        </div>
        {calibrationPicker}
        <div className="calibration-panel-section">
          <span className="calibration-panel-muted">New calibration</span>
          <div className="calibration-panel-row">
            <span>{charucoTags.join(', ')}</span>
            <IconButton icon="settings-icon" ariaLabel="Board settings" onClick={handleOpenSettings}
              tooltip tooltipText="Board settings" tooltipPosition="pos-left"/>
          </div>
          {alignmentSettings}
          {createButtons}
        </div>
        {showCalibrationSettings && <CalibrationSettings onClose={handleCloseSettings}/>}
        {referenceFrame && <details ref={advancedDisclosureRef} className="settings-disclosure">
          <summary>Reference frame</summary>
          {referenceFrame}
        </details>}
      </div>
    </>
  );
};

export default CalibrationModule;
