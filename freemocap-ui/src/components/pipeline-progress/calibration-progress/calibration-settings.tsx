import {createPortal} from 'react-dom';
import {CalibrationBoardMode, CALIBRATION_SOLVER_LABELS} from "@/store/slices/calibration/calibration-types";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import SubactionHeader from "@/components/ui-components/SubactionHeader";
import ValueSelector from "@/components/ui-components/ValueSelector";
import IconButton from "@/components/ui-components/IconButton";
import NameDropdownSelector from "@/components/ui-components/NameDropdownSelector";
import { useCalibration } from "@/hooks/useCalibration";
import PromptTooltip from "@/components/ui-components/PromptTooltip";
import charucoSettingsImage from "@/assets/images/charuco_settings.webp";

enum BoardPreset { AUTO = "AUTO", LETTER = "5 x 3", TEST = "7 x 5", CUSTOM = "Custom" }

interface BoardPresetDims {
  squares_x: number;
  squares_y: number;
}

const BOARD_PRESETS: Record<BoardPreset.LETTER | BoardPreset.TEST, BoardPresetDims> = {
  "5 x 3": { squares_x: 5, squares_y: 3 },
  "7 x 5": { squares_x: 7, squares_y: 5 },
};

const PRESET_OPTIONS: BoardPreset[] = Object.values(BoardPreset);

interface CalibrationSettingsProps {
  /** What was clicked to open it. It opens beside that. */
  anchor: HTMLElement;
  onClose?: () => void;
}

const WIDTH = 320, GAP = 12;

/** On the side with room for it, growing towards the middle of the window. */
function besideAnchor(anchor: HTMLElement): React.CSSProperties {
  const { left, right, top, bottom } = anchor.getBoundingClientRect();
  return {
    left: right + GAP + WIDTH <= window.innerWidth ? right + GAP : Math.max(GAP, left - GAP - WIDTH),
    ...(top > window.innerHeight / 2 ? { bottom: Math.max(GAP, window.innerHeight - bottom) } : { top: Math.max(GAP, top) }),
  };
}

const CalibrationSettings = ({ anchor, onClose }: CalibrationSettingsProps) => {
  const modalRef = useRef<HTMLDivElement>(null);
  const { config, updateCalibrationConfig } = useCalibration();
  const board = config.charucoBoard;

  const handleClose = useCallback(() => {
    if (onClose) onClose();
  }, [onClose]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        modalRef.current &&
        !modalRef.current.contains(event.target as Node) &&
        !anchor.contains(event.target as Node)
      ) {
        handleClose();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") handleClose();
    };

    document.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [anchor, handleClose]);

  const [place] = useState(() => besideAnchor(anchor));

  const currentPreset = useMemo<BoardPreset>(() => {
    if (config.boardMode === CalibrationBoardMode.AUTO) return BoardPreset.AUTO;
    for (const [preset, dims] of Object.entries(BOARD_PRESETS)) {
      if (
        dims.squares_x === board.squares_x &&
        dims.squares_y === board.squares_y
      ) {
        return preset as BoardPreset;
      }
    }
    return BoardPreset.CUSTOM;
  }, [board.squares_x, board.squares_y, config.boardMode]);

  const [forcedCustom, setForcedCustom] = useState(false);
  const [showTooltip, setShowTooltip] = useState(() => {
    return !localStorage.getItem("calibration:onboarding:dismissed");
  });

  const closeTooltip = useCallback(() => {
    setShowTooltip(false);
    localStorage.setItem("calibration:onboarding:dismissed", "true");
  }, []);

  const toggleTooltip = useCallback(() => {
    setShowTooltip((prev) => {
      const next = !prev;
      if (next) {
        // User is opening it manually — remove dismissed flag so closing will re-dismiss
        localStorage.removeItem("calibration:onboarding:dismissed");
      }
      return next;
    });
  }, []);

  const displayedPreset: BoardPreset = forcedCustom ? BoardPreset.CUSTOM : currentPreset;

  const handlePresetChange = useCallback(
    (value: string) => {
      const preset = value as BoardPreset;
      if (preset === BoardPreset.CUSTOM) {
        updateCalibrationConfig({boardMode: CalibrationBoardMode.EXPLICIT});
        setForcedCustom(true);
        return;
      }
      setForcedCustom(false);
      if (preset === BoardPreset.AUTO) {
        updateCalibrationConfig({boardMode: CalibrationBoardMode.AUTO});
        return;
      }
      updateCalibrationConfig({
        boardMode: CalibrationBoardMode.EXPLICIT,
        charucoBoard: { ...board, ...BOARD_PRESETS[preset] },
      });
    },
    [board, updateCalibrationConfig],
  );

  return createPortal(
    <div role="dialog" aria-label="ChArUco board settings" style={place} className="calibration-settings-flyout pos-fixed draggable border-1 border-black elevated-sharp flex flex-col p-1 bg-dark br-2 reveal fadeIn gap-1">
      <div
        className="gap-1 flex flex-col right-0 p-2 bg-middark br-1 z-1"
        ref={modalRef}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}

        <div className="flex flex-row justify-content-space-between items-center">
          <div className="flex flex-row flex-1 justify-content-space-between items-center w-100">
            <SubactionHeader text="Charuco board settings" />
            <IconButton icon="close-icon" ariaLabel="Close board settings" onClick={handleClose}/>
            <div
              data-onboarding="calibration:charuco-settings"
              className="flex flex-row pos-rel gap-1 items-center"
            >
              <IconButton
                icon="explainer-icon"
                className="button sm"
                onClick={toggleTooltip}
                tooltip
                tooltipText="Learn about ChArUco"
                tooltipPosition="pos-left"
              />
            </div>
          </div>
        </div>

        {/* It keeps beside its parent, so its parent is the whole popup and not the button that opens it. */}
        <PromptTooltip
          show={showTooltip}
          title="Understand board settings"
          text={
            "Preset: The type of tile-based charuco board, either 3×5 or 7×5.\n" +
            "Square length: The exact dimension of each black square. Measure this square precisely in millimeters.\n" +
            "Solver method: Anipose estimates the camera calibration from board observations."
          }
          image={true}
          imageSrc={charucoSettingsImage}
          position="pos-right"
          variant="default"
          onClose={closeTooltip}
        />

        {/* Preset dropdown */}
        <div className="flex p-1 flex-row gap-1 items-center justify-content-space-between">
          <span className="text sm">Preset</span>
          <NameDropdownSelector
            key={displayedPreset}
            options={PRESET_OPTIONS}
            initialValue={displayedPreset}
            onChange={handlePresetChange}
            className="flex flex-row"
          />
        </div>

        {displayedPreset === BoardPreset.AUTO && <p className="text sm">
          Detects the board layout only: 5×3 first, then 7×5.
          Measure your board and enter its square length below; AUTO cannot determine physical size.
        </p>}
        {/* X Square Size */}
        <div className="flex p-1 flex-row gap-1 items-center justify-content-space-between">
          <span className="text sm">X Square Size</span>
          <ValueSelector
            value={board.squares_x}
            min={2}
            max={20}
            step={1}
            unit=""
            disabled={displayedPreset !== "Custom"}
            onChange={(v) =>
              updateCalibrationConfig({
                charucoBoard: { ...board, squares_x: v },
              })
            }
          />
        </div>

        {/* Y Square Size */}
        <div className="flex p-1 flex-row gap-1 items-center justify-content-space-between">
          <span className="text sm">Y Square Size</span>
          <ValueSelector
            value={board.squares_y}
            min={2}
            max={20}
            step={1}
            unit=""
            disabled={displayedPreset !== "Custom"}
            onChange={(v) =>
              updateCalibrationConfig({
                charucoBoard: { ...board, squares_y: v },
              })
            }
          />
        </div>

        <SubactionHeader text="Board Dimensions" />

        {/* Square length */}
        <div className="flex p-1 flex-row gap-1 items-center justify-content-space-between">
          <span className="text sm">Square length</span>
          <ValueSelector
            value={board.square_length_mm}
            min={1}
            max={9999999}
            step={0.1}
            unit="mm"
            onChange={(v) =>
              updateCalibrationConfig({
                charucoBoard: { ...board, square_length_mm: v },
              })
            }
          />
        </div>

        <SubactionHeader text="Solver settings" />

        <div className="flex p-1 flex-row gap-1 items-center justify-content-space-between">
          <span className="text sm">Method</span>
          <span className="text sm">{CALIBRATION_SOLVER_LABELS[config.solverMethod]}</span>
        </div>
      </div>
    </div>, document.body
  );
};

export default CalibrationSettings;
