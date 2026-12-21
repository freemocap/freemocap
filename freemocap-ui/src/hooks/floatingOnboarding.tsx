  // FloatingOnboarding.tsx ::::: Pooya Moradi M. 2026  <poamrd@gmail.com> :::::
  /*
  EXAMPLE USAGE: WITH PROMPTTOOLTIP

  IMPORT BOTH
  import {FloatingOnboarding} from "@/hooks/floatingOnboarding";
  import PromptTooltip from "@/components/ui-components/promptTooltip";
  ADD [data-onboarding="XXXXXX"] TO THE REFERENCE DOM DELEMENT TO ANCHOR TO



  <FloatingOnboarding
            target='[data-onboarding="connect-cameras"]'
            
            offset={16}
          >
                      <PromptTooltip
                          show={true} // add condition when to show the prompt tooltip
                          title="Connect Cameras"
                          text="Make sure you have at least one camera plugged in, then hit Connect to start streaming."
                          position="pos-right"
                          variant="boarding"
                          onClose={() => {
                          // console.log("Tooltip closed");
                          }}
                      />
          </FloatingOnboarding>

          */

  import React, {
    ReactNode,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    isValidElement,
    cloneElement,
  } from "react";

  import { createPortal } from "react-dom";

  interface FloatingOnboardingProps {
    // CSS selector of target element
    target: string;
    zIndex?: number;

    offsetTop?: number;
    offsetLeft?: number;

    // Tooltip / overlay content
    children: ReactNode;

    // Show / hide onboarding
    show?: boolean;

    // Additional CSS classes
    className?: string;
  }

  type Position = {
    top: number;
    left: number;
  };

  export function FloatingOnboarding({
    target,
    zIndex = 99,
    children,
    show = true,
className,
    offsetTop = 0,
    offsetLeft = 0,
  }: FloatingOnboardingProps) {

    const tooltipRef =
      useRef<HTMLDivElement | null>(null);

    const [mounted, setMounted] =
      useState(false);

    const [targetElement, setTargetElement] =
      useState<HTMLElement | null>(null);

    const [position, setPosition] =
      useState<Position>({
        top: 0,
        left: 0,
      });


const childShouldRender =
  isValidElement(children)
    ? (children.props as { show?: boolean }).show !== false
    : true;

    
    // Internal auto-unmount state
    const [isActive, setIsActive] =
      useState(true);
      useEffect(() => {
  if (childShouldRender) {
    setIsActive(true);
  }
}, [childShouldRender]);

    const VIEWPORT_PADDING = 12;





    const POSITION_TRANSITION =
      "top 0.01s linear, left 0.01s linear";

      useEffect(() => {
        let observer: MutationObserver | null =
          null;

        const syncTarget = () => {
          const el = document.querySelector(
            target
          ) as HTMLElement | null;

          if (!el || !document.body.contains(el)) {
            setTargetElement(null);
            return;
          }

          const rect = el.getBoundingClientRect();

          const style =
            window.getComputedStyle(el);

          const isHidden =
            style.display === "none" ||
            style.visibility === "hidden" ||
            style.opacity === "0" ||
            rect.width === 0 ||
            rect.height === 0;

          if (isHidden) {
            setTargetElement(null);
            return;
          }

          setTargetElement(el);
        };

        // initial sync
        syncTarget();

        // dynamic app watcher
        observer = new MutationObserver(() => {
          syncTarget();
        });

        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: [
            "style",
            "class",
            "hidden",
          ],
        });

        // viewport/activity updates
        window.addEventListener(
          "resize",
          syncTarget
        );

        window.addEventListener(
          "scroll",
          syncTarget,
          true
        );

        return () => {
          observer?.disconnect();

          window.removeEventListener(
            "resize",
            syncTarget
          );

          window.removeEventListener(
            "scroll",
            syncTarget,
            true
          );
        };
      }, [target]);

    useEffect(() => {
      setMounted(true);
    }, []);

    const updatePosition = () => {
      if (!targetElement) return;

        // target got removed dynamically
        if (!document.body.contains(targetElement)) {
          setTargetElement(null);
          return;
        }

      if (!tooltipRef.current) return;

      const targetRect =
        targetElement.getBoundingClientRect();

      const targetWidth = targetRect.width;
      const targetHeight = targetRect.height;

      tooltipRef.current.style.width =
        `${targetWidth}px`;

      tooltipRef.current.style.height =
        `${targetHeight}px`;

      tooltipRef.current.style.minWidth =
        `${targetWidth}px`;

      tooltipRef.current.style.minHeight =
        `${targetHeight}px`;

      const tooltipRect =
        tooltipRef.current.getBoundingClientRect();

      let left =
        targetRect.left +
        targetRect.width / 2 -
        tooltipRect.width / 2;

      let top =
        targetRect.top +
        targetRect.height / 2 -
        tooltipRect.height / 2;

    left += offsetLeft;
      top += offsetTop;

      // if (left < VIEWPORT_PADDING) {
      //   left = VIEWPORT_PADDING;
      // }

      // if (
      //   left + tooltipRect.width >
      //   window.innerWidth - VIEWPORT_PADDING
      // ) {
      //   left =
      //     window.innerWidth -
      //     tooltipRect.width -
      //     VIEWPORT_PADDING;
      // }

      // if (top < VIEWPORT_PADDING) {
      //   top = VIEWPORT_PADDING;
      // }

      // if (
      //   top + tooltipRect.height >
      //   window.innerHeight -
      //     VIEWPORT_PADDING
      // ) {
      //   top =
      //     window.innerHeight -
      //     tooltipRect.height -
      //     VIEWPORT_PADDING;
      // }

      setPosition((prev) => (prev.top === top && prev.left === left ? prev : {
        top,
        left,
      }));
    };

    useLayoutEffect(() => {
      updatePosition();
    }, [targetElement]);

    useEffect(() => {
      if (!targetElement) return;

      updatePosition();

      const handleUpdate = () => {
        updatePosition();
      };

      window.addEventListener(
        "scroll",
        handleUpdate,
        true
      );

      window.addEventListener(
        "resize",
        handleUpdate
      );

      const resizeObserver =
        new ResizeObserver(() => {
          updatePosition();
        });

      resizeObserver.observe(targetElement);

      if (tooltipRef.current) {
        resizeObserver.observe(
          tooltipRef.current
        );
      }

      let frame = 0;

      const loop = () => {
        updatePosition();

        frame = requestAnimationFrame(loop);
      };

      frame = requestAnimationFrame(loop);

      return () => {
        window.removeEventListener(
          "scroll",
          handleUpdate,
          true
        );

        window.removeEventListener(
          "resize",
          handleUpdate
        );

        resizeObserver.disconnect();

        cancelAnimationFrame(frame);
      };
    }, [targetElement]);



    let content = children;

    if (isValidElement(children)) {
      content = cloneElement(
        children as React.ReactElement<any>,
        {
          __floatingOnboardingUnmount:
            () => {
              setIsActive(false);
            },
        }
      );
    }

    if (!mounted) return null;

   if (!show || !childShouldRender)
    return null;

    if (!targetElement) return null;

    
    // Auto-remove container
    if (!isActive) return null;

    return createPortal(
      <div
        className={`prompt-tooltip-reference-container${className ? ` ${className}` : ''}`}
        ref={tooltipRef}
        style={{
          position: "fixed",

          top: position.top,
          left: position.left,

          zIndex,

          boxSizing: "border-box",

          transition:
            POSITION_TRANSITION,

          pointerEvents: "none",

          userSelect: "none",
          WebkitUserSelect: "none",

          touchAction: "none",

          WebkitTouchCallout: "none",
        }}
      >
        {content}
      </div>,
      document.body
    );
  }
