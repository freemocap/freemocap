import React, { useEffect, useState } from "react";
import clsx from "clsx";
import IconButton from "./IconButton";
import ButtonSm from "./ButtonSm";
import TooltipSurface from './TooltipSurface';

type TooltipPosition = "pos-top" | "pos-top-left" | "pos-top-right" | "pos-bottom" | "pos-bottom-left" | "pos-bottom-right" | "pos-left" | "pos-right";
type TooltipVariant = "default" | "warning" | "boarding";

interface PromptTooltipProps {
  onClick?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  show?: boolean;
  title?: string;
  text: React.ReactNode;
  image?: boolean;
  imageSrc?: string;
  button?: boolean;
  buttonText?: string;
  buttonType?: string;
  buttonIcon?: string;
  onButtonClick?: () => void;
  secondButton?: {text: string; onClick: () => void};
  onClose?: () => void;
  __floatingOnboardingUnmount?: () => void;
  position?: TooltipPosition;
  variant?: TooltipVariant;
  className?: string;
  innerClassName?: string;
}

const PromptTooltip: React.FC<PromptTooltipProps> = ({
  onClick,
  onMouseEnter,
  onMouseLeave,
  show = false,
  title = "",
  text,
  image = false,
  imageSrc = "",
  button = false,
  buttonText = "Continue",
  buttonType = "",
  buttonIcon = "",
  onButtonClick = () => {},
  secondButton,
  onClose = () => {},
  __floatingOnboardingUnmount = () => {},
  position = "pos-right",
  variant = "default",
  className = "",
  innerClassName = "",
}) => {
  const [isVisible, setIsVisible] = useState(show);

  useEffect(() => {
    setIsVisible(show);
  }, [show]);

  if (!isVisible) return null;

  const variantClasses = {
    default: "border-gray800",
    warning: "border-warning",
    boarding: "border-blue",
  };

  const handleClose = () => {
    setIsVisible(false);
    onClose();
    __floatingOnboardingUnmount();
  };

  return (
    <TooltipSurface open onDismiss={handleClose}
      onClick={onClick}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={clsx(
        "prompt-tooltip-container text-wrap border-1 border-solid border-mid-black tooltip-container elevated-sharp",
        position,
        "p-01 br-3 bg-dark",
        className,
      )}
    >
      <div
        className={clsx(
          "floating-tooltip-inner",
          "gap-2",
          "flex",
          "flex-col",
          "pos-rel",
          "br-2",
          "border-1 border-solid",
          "p-2",
          variantClasses[variant],
          innerClassName,
        )}
      >
        <div className="icon-button-holder flex flex-row pos-abs top-4 right-4 z-2">
          <IconButton
            icon="close-icon"
            onClick={(event) => {event.stopPropagation(); handleClose();}}
            className="tertiary icon-size-20"
          />
        </div>

        {title && (
          <div className="tooltip-title-holder flex flex-row pos-rel">
            <h3 className="text-white text lg mb-2">{title}</h3>
          </div>
        )}

        {image && imageSrc && (
          <div className="tooltip-image-holder br-1 overflow-hidden flex flex-row pos-rel">
            <div className="image-container width-200 height-80 overflow-hidden flex flex-row pos-rel">
              <img src={imageSrc} className="object-contain width-full height-full" />
            </div>
          </div>
        )}

        <div className="tooltip-description-holder flex flex-row pos-rel">
          <div className="tooltip-help-content text md" style={{ whiteSpace: "pre-line" }}>{text}</div>
        </div>

        {button && (
          <div className="tooltip-button-holder flex flex-row flex-1 items-center gap-1 fit-content w-full min-w-full">
            <ButtonSm
              text={buttonText}
              iconClass={buttonIcon}
              buttonType={buttonType}
              onClick={onButtonClick}
              className="flex-1 bg-primary externallink tertiary full-width flex-inline text-left items-center full-width justify-center"
            />
          </div>
        )}
        {secondButton && (
          <div className="tooltip-button-holder flex flex-row flex-1 items-center gap-1 fit-content w-full min-w-full">
            <ButtonSm
              text={secondButton.text}
              onClick={secondButton.onClick}
              className="flex-1 bg-primary externallink tertiary full-width flex-inline text-left items-center full-width justify-center"
            />
          </div>
        )}
      </div>
    </TooltipSurface>
  );
};

export default PromptTooltip;
