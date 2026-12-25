import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { ServerSafeStop } from "@t3tools/contracts/server";
import { getMessages, msg, part, plural, T, useMessages } from "gt-react";
import { useEffect, useRef } from "react";

import type { MessageResolver } from "~/i18n/messages";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { primaryHasSafeStopAtom, primarySafeStopAtom, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { SettingsRow } from "./settings/settingsLayout";
import { useSearchableSetting } from "./settings/settingsSearch";
import { Button } from "./ui/button";
import { toastManager } from "./ui/toast";
import { stackedThreadToast } from "./ui/toastHelpers";

/** Stops the agents of this app's own server between two commands, or lets them go on. */
export function useSafeStop() {
  const environmentId = usePrimaryEnvironmentId();
  const status = useAtomValue(primarySafeStopAtom);
  const supported = useAtomValue(primaryHasSafeStopAtom);
  const allowed = useAtomValue(serverEnvironment.startSafeStop.permissionAtom(environmentId));
  const start = useAtomCommand(serverEnvironment.startSafeStop, { reportFailure: false });
  const cancel = useAtomCommand(serverEnvironment.cancelSafeStop, { reportFailure: false });
  if (environmentId === null || !supported) return { status: null, toggle: undefined };
  const toggle = async () => {
    const stops = status === null;
    const result = await (stops ? start : cancel)({ environmentId, input: {} });
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const m = await getMessages();
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: stops
          ? m(msg("Could not stop the agents"))
          : m(msg("Could not let the agents go on")),
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
      }),
    );
  };
  return { status, toggle: allowed ? toggle : undefined };
}

function safeStopText({ ready, threads, backgroundTasks }: ServerSafeStop, m: MessageResolver) {
  if (!ready) {
    return threads === 0
      ? m(msg("No agent starts a new command."))
      : m(
          msg`${plural(
            { threads },
            {
              one: part`${{ threads }} agent is finishing its command. Keep the computer on.`,
              other: part`${{ threads }} agents are finishing their commands. Keep the computer on.`,
            },
          )}`,
        );
  }
  return backgroundTasks === 0
    ? m(msg("You can turn off the computer. The agents go on when T3 Code opens again."))
    : m(
        msg`${plural(
          { backgroundTasks },
          {
            one: part`You can turn off the computer. The agents go on when T3 Code opens again. ${{ backgroundTasks }} background command will end.`,
            other: part`You can turn off the computer. The agents go on when T3 Code opens again. ${{ backgroundTasks }} background commands will end.`,
          },
        )}`,
      );
}

export function SafeStopSettingsRow() {
  const m = useMessages();
  const setting = useSearchableSetting();
  const { status, toggle } = useSafeStop();
  if (toggle === undefined) return null;
  return (
    <SettingsRow
      {...setting("safe-stop")}
      description={
        status === null
          ? m(
              msg(
                "Before you turn off the computer, let every agent finish its command and start no other.",
              ),
            )
          : safeStopText(status, m)
      }
      control={
        <Button size="sm" variant="outline" onClick={() => void toggle()}>
          {status === null ? <T>Stop safely</T> : <T>Let agents go on</T>}
        </Button>
      }
    />
  );
}

/** Says on every screen that the agents are held, and when the computer can be turned off. */
export function SafeStopToastCoordinator() {
  const m = useMessages();
  const { status, toggle } = useSafeStop();
  const toast = useRef<{ id: string; ready: boolean; closed: boolean } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens, updates and closes an imperative toastManager toast to match the server's safe stop
  useEffect(() => {
    const shown = toast.current;
    if (status === null) {
      if (shown !== null) toastManager.close(shown.id);
      toast.current = null;
      return;
    }
    const options = stackedThreadToast({
      type: status.ready ? "success" : "loading",
      title: status.ready ? m(msg("Agents stopped")) : m(msg("Stopping agents")),
      description: safeStopText(status, m),
      timeout: 0,
      ...(toggle === undefined
        ? {}
        : {
            actionProps: { children: m(msg("Let agents go on")), onClick: () => void toggle() },
          }),
      data: { hideCopyButton: true },
    });
    if (shown !== null && !shown.closed) {
      toastManager.update(shown.id, options);
      shown.ready = status.ready;
      return;
    }
    // Closed by the person: only the news that the computer can be turned off opens it again.
    if (shown !== null && (shown.ready || !status.ready)) return;
    const next = { id: "", ready: status.ready, closed: false };
    next.id = toastManager.add({
      ...options,
      onClose: () => {
        next.closed = true;
      },
    });
    toast.current = next;
  }, [m, status, toggle]);

  return null;
}
