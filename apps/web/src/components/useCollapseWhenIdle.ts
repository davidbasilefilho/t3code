import { useEffect, type RefObject } from "react";
import { useStableCallback } from "../hooks/useStableCallback";

const INTERACTIONS = ["pointermove", "pointerdown", "wheel", "keydown", "focusin"] as const;

const WORK_ELSEWHERE = ["pointerdown", "keydown", "wheel"] as const;

/**
 * Runs `collapse` once the area went `seconds` without a pointer, a key or an open menu. A pointer
 * resting on it is someone reading, until they work elsewhere and leave it there.
 */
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
    let workedElsewhere = false;
    let timer = setTimeout(check, idleMs);
    function check() {
      const reading = !workedElsewhere && area!.matches(":hover");
      if (reading || area!.querySelector("[data-popup-open]")) lastUsed = performance.now();
      const left = lastUsed + idleMs - performance.now();
      if (left <= 0) collapse();
      else timer = setTimeout(check, left);
    }
    const used = () => {
      lastUsed = performance.now();
      workedElsewhere = false;
    };
    const elsewhere = (event: Event) => {
      if (!area.contains(event.target as Node)) workedElsewhere = true;
    };
    const page = area.ownerDocument;
    for (const type of INTERACTIONS) area.addEventListener(type, used, { passive: true });
    for (const type of WORK_ELSEWHERE) page.addEventListener(type, elsewhere, { passive: true });
    return () => {
      clearTimeout(timer);
      for (const type of INTERACTIONS) area.removeEventListener(type, used);
      for (const type of WORK_ELSEWHERE) page.removeEventListener(type, elsewhere);
    };
  }, [armed, collapse, seconds, areaRef]);
}
