import { toastManager } from "../ui/toast";

const ESCAPE_STOP_WINDOW_MS = 2_000;

let armed: { threadKey: string | null; until: number; toastId: string } | null = null;

/** Whether this Escape is the second within two seconds for the thread. The first one only shows the hint. */
export function confirmEscapeStop(threadKey: string | null, hint: string): boolean {
  const previous = armed;
  armed = null;
  if (previous) toastManager.close(previous.toastId);
  if (previous?.threadKey === threadKey && performance.now() < previous.until) return true;
  armed = {
    threadKey,
    until: performance.now() + ESCAPE_STOP_WINDOW_MS,
    toastId: toastManager.add({ type: "info", title: hint, timeout: ESCAPE_STOP_WINDOW_MS }),
  };
  return false;
}
