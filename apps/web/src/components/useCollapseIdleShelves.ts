import { useEffect, type RefObject } from "react";
import { useStableCallback } from "../hooks/useStableCallback";

const INTERACTIONS = ["pointermove", "pointerdown", "wheel", "keydown", "focusin"] as const;

/** Runs `collapse` once the sidebar went `seconds` without a pointer, a key or an open menu. */
export function useCollapseIdleShelves(input: {
  readonly sidebarRef: RefObject<HTMLElement | null>;
  readonly armed: boolean;
  readonly seconds: number;
  readonly collapse: () => void;
}) {
  const { sidebarRef, armed, seconds } = input;
  const collapse = useStableCallback(input.collapse);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer measured against DOM events
  useEffect(() => {
    const sidebar = sidebarRef.current;
    if (!armed || sidebar === null) return;
    const idleMs = seconds * 1_000;
    let lastUsed = performance.now();
    let timer = setTimeout(check, idleMs);
    function check() {
      if (sidebar!.querySelector("[data-popup-open]")) lastUsed = performance.now();
      const left = lastUsed + idleMs - performance.now();
      if (left <= 0) collapse();
      else timer = setTimeout(check, left);
    }
    const used = () => {
      lastUsed = performance.now();
    };
    for (const type of INTERACTIONS) sidebar.addEventListener(type, used, { passive: true });
    return () => {
      clearTimeout(timer);
      for (const type of INTERACTIONS) sidebar.removeEventListener(type, used);
    };
  }, [armed, collapse, seconds, sidebarRef]);
}
