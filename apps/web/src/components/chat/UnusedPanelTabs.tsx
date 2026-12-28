import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect } from "react";
import { useThreadHasUnsentDraft } from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useOwnerWindow } from "../../lib/ownerWindow";
import type { RightPanelSurface } from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";

const UNUSED_TAB_MS = 2 * 60_000;
const PANEL = "[data-right-panel-tabbar],[data-right-panel-surface-content]";
const INPUTS = "textarea, input:not([type]), input[type=text], [contenteditable=true]";

/** These hold something live that closing would end: a page, a shell, a phone. */
const KEPT_KINDS = new Set<RightPanelSurface["kind"]>(["preview", "terminal", "device"]);

interface UnusedPanelTabsProps {
  readonly threadRef: ScopedThreadRef;
  readonly surfaces: ReadonlyArray<RightPanelSurface>;
  readonly activeSurfaceId: string | null;
  readonly unsavedSurfaceIds: ReadonlySet<string>;
  readonly onClose: (surface: RightPanelSurface) => void;
}

/** Closes tabs of the right panel that went unused while the user worked elsewhere. */
export function UnusedPanelTabs(props: UnusedPanelTabsProps) {
  return props.surfaces
    .filter((surface) => !KEPT_KINDS.has(surface.kind) && !props.unsavedSurfaceIds.has(surface.id))
    .map((surface) => (
      <UnusedPanelTab
        key={surface.id}
        surface={surface}
        childRef={
          surface.kind === "thread"
            ? scopeThreadRef(props.threadRef.environmentId, surface.threadId)
            : null
        }
        active={surface.id === props.activeSurfaceId}
        onClose={props.onClose}
      />
    ));
}

function UnusedPanelTab(props: {
  readonly surface: RightPanelSurface;
  readonly childRef: ScopedThreadRef | null;
  readonly active: boolean;
  readonly onClose: (surface: RightPanelSurface) => void;
}) {
  const { active, childRef } = props;
  const view = useOwnerWindow();
  const shell = useQuietThreadShell(childRef);
  const hasDraft = useThreadHasUnsentDraft(childRef);
  const needed =
    hasDraft ||
    (shell !== null &&
      (isThreadWorking(shell) || shell.hasPendingApprovals || shell.hasPendingUserInput));
  const close = useStableCallback(() => props.onClose(props.surface));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer measured against DOM events
  useEffect(() => {
    if (needed) return;
    let timer: number | undefined;
    const stop = () => {
      view.clearTimeout(timer);
      timer = undefined;
    };
    const start = () => {
      timer ??= view.setTimeout(() => {
        timer = undefined;
        if (active && hasTypedText(view.document)) start();
        else close();
      }, UNUSED_TAB_MS);
    };
    if (!active) {
      start();
      return stop;
    }
    // Reading moves nothing, so the time runs only once the user works outside the panel.
    const onUse = (event: Event) => {
      if ((event.target as Element | null)?.closest?.(PANEL)) stop();
      else if (event.type !== "pointermove") start();
    };
    const listening = new AbortController();
    for (const type of ["pointerdown", "pointermove", "wheel", "keydown"])
      view.document.addEventListener(type, onUse, {
        capture: true,
        passive: true,
        signal: listening.signal,
      });
    return () => {
      listening.abort();
      stop();
    };
  }, [active, close, needed, view]);
  return null;
}

function hasTypedText(document: Document) {
  const fields = document.querySelectorAll<HTMLElement>(
    `[data-right-panel-surface-content] :is(${INPUTS})`,
  );
  return Array.from(fields).some((field) =>
    Boolean(("value" in field ? String(field.value) : (field.textContent ?? "")).trim()),
  );
}
