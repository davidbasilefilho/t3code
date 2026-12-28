import { useEffect, type RefObject } from "react";
import { useStableCallback } from "../hooks/useStableCallback";

const INTERACTIONS = ["pointermove", "pointerdown", "wheel", "keydown", "focusin"] as const;

/** Runs `collapse` once the area went `seconds` without a pointer, a key or an open menu. */
export function useCollapseWhenIdle(input: {
  readonly areaRef: RefObject<HTMLElement | null>;
  readonly armed: boolean;
  readonly seconds: number;
  readonly collapse: () => void;
}) {
  const { areaRef, armed, seconds } = input;
  const collapse = useStableCallback(input.collapse);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer measured against DOM events
  useEffect(() => {
    const area = areaRef.current;
    if (!armed || area === null) return;
    const idleMs = seconds * 1_000;
    let lastUsed = performance.now();
    let timer = setTimeout(check, idleMs);
    function check() {
      if (area!.querySelector("[data-popup-open]")) lastUsed = performance.now();
      const left = lastUsed + idleMs - performance.now();
      if (left <= 0) collapse();
      else timer = setTimeout(check, left);
    }
    const used = () => {
      lastUsed = performance.now();
    };
    for (const type of INTERACTIONS) area.addEventListener(type, used, { passive: true });
    return () => {
      clearTimeout(timer);
      for (const type of INTERACTIONS) area.removeEventListener(type, used);
    };
  }, [armed, collapse, seconds, areaRef]);
}
