import { isElementOfAnyWindow } from "../../lib/ownerWindow";

export function isHorizontalWheel(
  deltaY: number,
  wheel?: Pick<WheelEvent, "deltaX" | "shiftKey">,
): boolean {
  // Shift-wheel scrolls sideways; trackpads can add vertical noise to a horizontal swipe.
  return Boolean(wheel?.shiftKey || Math.abs(wheel?.deltaX ?? 0) > Math.abs(deltaY));
}

export function isTimelineScrollTarget(
  target: EventTarget | null,
  timeline: HTMLElement,
  deltaY: number,
  wheel?: Pick<WheelEvent, "deltaX" | "shiftKey">,
): boolean {
  if (!isElementOfAnyWindow(target) || !timeline.contains(target) || deltaY === 0) return false;
  if (isHorizontalWheel(deltaY, wheel)) return false;

  for (
    let element: Element | null = target;
    element && element !== timeline;
    element = element.parentElement
  ) {
    const style = getComputedStyle(element);
    if (style.overflowY !== "auto" && style.overflowY !== "scroll") continue;

    const canScroll =
      deltaY < 0
        ? element.scrollTop > 0
        : element.scrollTop < element.scrollHeight - element.clientHeight;
    if (
      canScroll ||
      style.overscrollBehaviorY === "contain" ||
      style.overscrollBehaviorY === "none"
    ) {
      return false;
    }
  }
  return true;
}

// Sandboxed iframe gestures are invisible to the parent; only their chained scroll arrives.
export function createUpwardScrollDetector(initial: { top: number; height: number }) {
  let baseline = initial;
  return (next: {
    top: number;
    height: number;
    minHeight?: number;
    clientHeight?: number;
    programmatic?: boolean;
  }) => {
    // A row shrinking then another growing before the scroll event arrives clamps scrollTop down
    // while the final height looks grown; only movement above the shrunk end is user scrolling.
    const clampedByShrink =
      next.minHeight !== undefined &&
      next.clientHeight !== undefined &&
      next.minHeight < baseline.height &&
      next.top >= Math.max(0, next.minHeight - next.clientHeight) - 1;
    if (
      next.programmatic ||
      next.height < baseline.height ||
      clampedByShrink ||
      next.top > baseline.top
    ) {
      baseline = next;
      return false;
    }
    if (next.top < baseline.top - 1) {
      baseline = next;
      return true;
    }
    // A slow scroll can move under a pixel per event; let those moves add up.
    baseline = { top: baseline.top, height: next.height };
    return false;
  };
}
