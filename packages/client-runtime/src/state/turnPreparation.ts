import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2PrepareTurnInput } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { type AtomCommand, runAtomCommand } from "./runtime.ts";

/** Below the two minutes after which the server stops an idle session. */
const REPEAT_AFTER_MS = 60_000;

let last: { readonly thread: string; readonly at: number } | null = null;

/** Call on each edit of an existing thread's draft; its agent then starts before the message is sent. */
export function prepareTurnWhileWriting<E>(
  registry: AtomRegistry.AtomRegistry,
  command: AtomCommand<
    { readonly environmentId: EnvironmentId; readonly input: OrchestrationV2PrepareTurnInput },
    void,
    E
  >,
  input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly serverConfig: Pick<ServerConfig, "environment"> | null | undefined;
    readonly draft: string;
  },
): void {
  const { environmentId, threadId } = input;
  if (
    input.draft.length === 0 ||
    input.serverConfig?.environment.capabilities.turnPreparation !== true
  ) {
    return;
  }
  const thread = `${environmentId}\u0000${threadId}`;
  // oxlint-disable-next-line effecttsgo/global-date -- called from edit handlers, outside any Effect.
  const at = Date.now();
  if (last?.thread === thread && at - last.at < REPEAT_AFTER_MS) return;
  last = { thread, at };
  void runAtomCommand(
    registry,
    command,
    { environmentId, input: { threadId } },
    { reportFailure: false },
  );
}
