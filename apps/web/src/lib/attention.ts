import { ClientCapabilities } from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { isPageInView } from "./documentActivity";

/** How long a focused window counts as attended after the last input in it. */
const ATTENTION_MS = 60_000;
const INPUT_EVENTS = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;

const attendedViews = new Map<Window, boolean>();
const listeners = new Set<() => void>();

function watchView(view: Window): void {
  let lastInputAt = performance.now();
  let timer: number | undefined;
  const update = () => {
    const remaining = lastInputAt + ATTENTION_MS - performance.now();
    const attended = view.document.hasFocus() && remaining > 0;
    if (attended && timer === undefined) {
      timer = view.setTimeout(() => {
        timer = undefined;
        update();
      }, remaining);
    }
    if (attended === attendedViews.get(view)) return;
    attendedViews.set(view, attended);
    for (const listener of listeners) listener();
  };
  const onInput = () => {
    lastInputAt = performance.now();
    if (!attendedViews.get(view)) update();
  };
  attendedViews.set(view, false);
  for (const type of INPUT_EVENTS) {
    view.addEventListener(type, onInput, { capture: true, passive: true });
  }
  view.addEventListener("focus", onInput);
  view.addEventListener("blur", update);
  if (view !== window) {
    view.addEventListener("pagehide", () => {
      attendedViews.delete(view);
      for (const listener of listeners) listener();
    });
  }
  update();
}

/** Whether someone is using `view`: it has focus and had input in the last minute. */
export function isAttended(view: Window): boolean {
  if (!attendedViews.has(view)) watchView(view);
  return attendedViews.get(view) === true;
}

export function subscribeAttention(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const isAnyViewAttended = () =>
  isAttended(window) || [...attendedViews.values()].some((attended) => attended);

const holdWhileUnattended = (limitMs: number) =>
  Effect.callback<void>((resume) => {
    if (isAnyViewAttended()) return resume(Effect.void);
    const release = () => {
      stop();
      resume(Effect.void);
    };
    const timer = window.setTimeout(release, limitMs);
    const unsubscribe = subscribeAttention(() => {
      if (isAnyViewAttended()) release();
    });
    const stop = () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
    return Effect.sync(stop);
  });

export const layerUnattendedPace = Layer.succeed(ClientCapabilities.UnattendedPace, {
  // A hidden page paints nothing, and its timers can be a minute late.
  betweenUpdates: Effect.suspend(() =>
    isPageInView(window) ? holdWhileUnattended(1_000) : Effect.void,
  ),
  betweenSaves: holdWhileUnattended(60_000),
});
