import { runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  idleCompactionOf,
  isCompactionCommandMessage,
  isOrchestrationV2WorkActive,
  isDeliveredProviderTurn,
  isNativeMaintenanceCommand,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
  ProjectionRuntimeRecoveryState,
} from "./ProjectionStore.ts";

import * as AgentHolder from "../process/agentHolder.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CLAUDE_PROVIDER } from "./Adapters/ClaudeAdapterSupport.ts";
import { isWaitingTool } from "./Adapters/claudeToolHold.ts";
import { originalTaskId } from "./captain.ts";
import { isPromptCacheWarm } from "./IdleCompaction.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import {
  type BackgroundWorkLossCause,
  awaitingProviderThreadId,
  cancelledRosterTaskWork,
  cancelledTurnItemWork,
  continuationFailedBeforePrompt,
  isAwaitedWork,
  isRestartContinuationSource,
  cancelledBeforeStart,
  isRestartNoteSource,
  neverStarted,
  restartCancelledBackgroundWorkNote,
  restartContinuationBlockReason,
  restartContinuationNote,
} from "./RestartBackgroundNote.ts";

const CONTINUE_PROMPT =
  "Continue where you left off. Your last turn was cut short, so a command or other action it started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.";

/** Claude, when the server stopped while no command ran. */
const CONTINUE_AFTER_CLEAN_STOP_PROMPT =
  "Continue where you left off. T3 Code stopped and started again between two of your tool calls, so no command was cut short. A call without a result did nothing: make it again if you still need it.";

const continueAfterCutPrompt = (cut: ReadonlyArray<string>) =>
  [
    "Continue where you left off. T3 Code stopped while this was running, so it may have finished, stopped halfway or done nothing:",
    ...cut.map((call) => `- ${call}`),
    "Before you repeat it or go on, check what it left behind, such as files, processes and changes on a remote. If you cannot tell, say so instead of repeating it.",
  ].join("\n");

const MAX_CUT_CALLS = 10;
const MAX_CUT_CALL_LENGTH = 4_000;
/** Recovery ends a thread and its subagents' threads one after another. */
const SAME_RESTART_MS = 60_000;

const MAX_CONTINUATION_CHAIN = 3;
const CONTINUATION_LOOP_WINDOW_MS = 5 * 60 * 1_000;

export function restartContinuationBlocked(
  ...args: Parameters<typeof restartContinuationBlockReason>
) {
  return restartContinuationBlockReason(...args) !== undefined;
}

/** A Stop from the user, or from the parent that delegated the task, that a restart cut short. */
export const restartStopRequested = Effect.fn("RestartContinuation.restartStopRequested")(
  function* <E>(
    getThreadRecords: <K extends ProjectionRecordField>(
      threadId: ThreadId,
      fields: ReadonlyArray<K>,
      filter: ProjectionRecordFilter,
    ) => Effect.Effect<ProjectionRecords<K>, E>,
    thread: Pick<
      ProjectionRuntimeRecoveryState["thread"],
      "id" | "lineage" | "forkedFrom" | "takenOver"
    >,
    source: Pick<OrchestrationV2Run, "id" | "delegatedTaskId" | "requestedAt">,
  ) {
    const { turnItems } = yield* getThreadRecords(thread.id, ["turnItems"], {
      turnItemRunIds: [source.id],
      turnItemTypes: ["run_interrupt_request"],
      turnItemStatuses: ["completed"],
    });
    if (turnItems.some((item) => item.runId === source.id && item.type === "run_interrupt_request"))
      return true;
    const { lineage } = thread;
    const taskId = source.delegatedTaskId ?? originalTaskId(thread);
    if (
      lineage.relationshipToParent !== "subagent" ||
      lineage.parentThreadId === null ||
      taskId === undefined
    )
      return false;
    const task = (yield* getThreadRecords(lineage.parentThreadId, ["subagents"], {
      subagentIds: [taskId],
    })).subagents.find((candidate) => candidate.id === taskId);
    // A settled task no longer owns later work in its thread.
    if (
      task === undefined ||
      task.runId === null ||
      task.result !== null ||
      !isOrchestrationV2WorkActive(task.status)
    )
      return false;
    const { turnItems: parentStops } = yield* getThreadRecords(
      lineage.parentThreadId,
      ["turnItems"],
      {
        turnItemTypes: ["run_interrupt_request"],
        turnItemStatuses: ["completed"],
        turnItemRunIds: [task.runId],
      },
    );
    // Work can start under a run that was stopped before, or a captain can take it over then.
    const sinceMs = Math.max(
      DateTime.toEpochMillis(source.requestedAt),
      thread.takenOver == null ? 0 : Date.parse(thread.takenOver.at),
    );
    return parentStops.some(
      (item) => DateTime.toEpochMillis(item.startedAt ?? item.updatedAt) >= sinceMs,
    );
  },
);

function describeCutCall(item: OrchestrationV2TurnItem): string | undefined {
  const text =
    item.type === "command_execution"
      ? `command: ${item.input}`
      : item.type === "file_change"
        ? `file change: ${item.fileName}`
        : // Claude's own remaining tools only read.
          item.type === "dynamic_tool" &&
            item.toolName?.startsWith("mcp__") &&
            !isWaitingTool(item.toolName)
          ? `tool: ${item.toolName}`
          : undefined;
  if (text === undefined || text.length <= MAX_CUT_CALL_LENGTH) return text;
  return `${graphemePrefix(text, MAX_CUT_CALL_LENGTH)}… (shortened)`;
}

/** The calls that recovery ended while they ran, in this thread and in its native subagents'. */
const cutCalls = Effect.fn("RestartContinuation.cutCalls")(function* <E>(
  getThreadRecords: <K extends ProjectionRecordField>(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
    filter: ProjectionRecordFilter,
  ) => Effect.Effect<ProjectionRecords<K>, E>,
  threadId: ThreadId,
  /** The run to continue, and those before it whose continuation never reached the agent. */
  runs: ReadonlyArray<OrchestrationV2Run>,
) {
  const ended = {
    turnItemTypes: ["command_execution", "file_change", "dynamic_tool"],
    turnItemStatuses: ["cancelled"],
  } as const satisfies ProjectionRecordFilter;
  const runIds = runs.map((run) => run.id);
  const own = yield* getThreadRecords(threadId, ["turnItems", "subagents"], {
    ...ended,
    turnItemRunIds: runIds,
    subagentRunIds: runIds,
  });
  const children = yield* Effect.forEach(
    own.subagents.flatMap((subagent) =>
      subagent.origin === "provider_native" && subagent.childThreadId !== null
        ? [subagent.childThreadId]
        : [],
    ),
    (childThreadId) => getThreadRecords(childThreadId, ["turnItems"], ended),
  );
  return [own, ...children]
    .flatMap(({ turnItems }) => turnItems)
    .flatMap((item) => {
      const { completedAt } = item;
      // A call that a hold kept from starting has no start time.
      if (item.startedAt === null || completedAt === null) return [];
      const withRun = runs.some(
        (run) =>
          run.completedAt !== null &&
          Math.abs(DateTime.toEpochMillis(run.completedAt) - DateTime.toEpochMillis(completedAt)) <=
            SAME_RESTART_MS,
      );
      return (withRun && describeCutCall(item)) || [];
    })
    .slice(-MAX_CUT_CALLS);
});

/** App-owned delegations continue in their own threads and report back. */
function hasOpenAwaitedWork(
  projection: Pick<ProjectionRuntimeRecoveryState, "runs" | "turnItems">,
  providerThread: ProjectionRuntimeRecoveryState["providerThreads"][number],
  held: boolean,
): boolean {
  const openItem = projection.turnItems.some((item) => {
    if (item.status !== "pending" && item.status !== "running" && item.status !== "waiting")
      return false;
    if (
      item.type === "subagent" &&
      item.origin === "app_owned" &&
      (item.childThreadId !== null || item.remoteChild !== undefined)
    )
      return false;
    const work = cancelledTurnItemWork(item);
    return (
      work !== undefined &&
      (held || isAwaitedWork(work)) &&
      awaitingProviderThreadId(item, projection.runs) === providerThread.id
    );
  });
  return (
    openItem ||
    (providerThread.ownerNodeId === null &&
      (providerThread.pendingBackgroundTasks ?? []).some(
        (task) => held || isAwaitedWork(cancelledRosterTaskWork(task)),
      ))
  );
}

/** Settled runs require a live session so stale crash records cannot wake them. */
export function restartContinuationRun(
  projection: Pick<
    ProjectionRuntimeRecoveryState,
    | "thread"
    | "runs"
    | "providerThreads"
    | "providerSessions"
    | "providerTurns"
    | "runtimeRequests"
    | "turnItems"
  >,
  now: DateTime.Utc,
  /** The thread's agent outlives the server. */
  held = false,
): OrchestrationV2Run | undefined {
  const run = projection.runs.reduce<OrchestrationV2Run | undefined>(
    (latest, candidate) =>
      candidate.status !== "queued" &&
      !neverStarted(candidate) &&
      (!latest || runRanAfter(candidate, latest))
        ? candidate
        : latest,
    undefined,
  );
  if (!run) return;
  const preparedContinuation =
    run.status === "starting" && run.restartContinuationOfRunId !== undefined;
  const settled = run.status === "completed" || run.status === "waiting";
  if (run.status !== "running" && !preparedContinuation && !settled) return;
  if (restartContinuationBlocked(projection, run, now, settled, held)) return;
  const liveTurnRequired = !preparedContinuation && !settled;
  if (projection.thread.providerInstanceId !== run.providerInstanceId) return;
  const providerThread = projection.providerThreads.find(
    (thread) => thread.id === run.providerThreadId,
  );
  if (
    !providerThread ||
    providerThread.appThreadId !== projection.thread.id ||
    providerThread.ownerNodeId !== null ||
    providerThread.providerInstanceId !== run.providerInstanceId ||
    providerThread.nativeThreadRef?.nativeId == null ||
    providerThread.nativeThreadRef.strength !== "strong" ||
    providerThread.nativeThreadRef.driver !== providerThread.driver ||
    (liveTurnRequired && providerThread.status !== "active") ||
    providerThread.status === "closed" ||
    providerThread.status === "archived"
  )
    return;
  const session = projection.providerSessions.find(
    (candidate) => candidate.id === providerThread.providerSessionId,
  );
  // Adapters remain ready during turns; only stopped or failed sessions rule out liveness.
  if (
    session === undefined ||
    session.providerInstanceId !== run.providerInstanceId ||
    session.driver !== providerThread.driver ||
    (!preparedContinuation && (session.status === "stopped" || session.status === "error"))
  )
    return;
  if (settled) return hasOpenAwaitedWork(projection, providerThread, held) ? run : undefined;
  if (
    liveTurnRequired &&
    !projection.providerTurns.some(
      (turn) =>
        turn.providerThreadId === providerThread.id &&
        turn.runAttemptId === run.activeAttemptId &&
        turn.status === "running",
    )
  )
    return;
  return run;
}

export const continueRestartedRun = Effect.fn("RestartContinuation.continueRestartedRun")(
  function* (input: {
    readonly threadId: ThreadId;
    readonly sourceRunId: RunId;
    readonly processLossCount?: number;
    readonly unheldQueuedRunIds?: ReadonlyArray<RunId>;
    readonly cause?: BackgroundWorkLossCause;
  }) {
    const ids = { threadId: input.threadId, sourceRunId: input.sourceRunId };
    const skip = (reason: string) =>
      Effect.logInfo("orchestration-v2.restart-continuation.skipped", { ...ids, reason });
    const settings = yield* ServerSettings.ServerSettingsService;
    const enabled = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (!enabled) return yield* skip("settings-unavailable");
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const held = (yield* AgentHolder.AgentHolders)?.inherited.has(input.threadId) === true;
    const messageId = MessageId.make(`message:restart-continuation:${input.sourceRunId}`);
    const projection = yield* threads.getThreadRecords(
      input.threadId,
      [
        "messages",
        "runs",
        "providerTurns",
        "attempts",
        "runtimeRequests",
        "turnItems",
        "providerThreads",
      ],
      { messageIds: [messageId], turnItemTypes: ["secret_request"] },
    );
    if (
      !held &&
      !resolveProjectSettings(enabled, projection.thread.projectId).settings
        .continueThreadsAfterServerUpdate
    )
      return yield* skip("disabled");
    if (projection.messages.some((message) => message.id === messageId))
      return yield* skip("already-dispatched");
    const source = projection.runs.find((run) => run.id === input.sourceRunId);
    if (!source) return yield* skip("source-not-found");
    if (
      !held &&
      !isRestartContinuationSource(source, projection.providerTurns) &&
      !continuationFailedBeforePrompt(source, projection.providerTurns)
    )
      return yield* skip("source-ineligible");
    const settled = isRestartNoteSource(source, projection.providerTurns);
    const reason = restartContinuationBlockReason(
      projection,
      source,
      yield* DateTime.now,
      settled,
      held,
    );
    if (reason) return yield* skip(reason);
    if (
      projection.runs.some(
        (run) =>
          run.id !== source.id &&
          run.status !== "queued" &&
          !cancelledBeforeStart(run) &&
          runRanAfter(run, source),
      )
    )
      return yield* skip("newer-run");
    if (projection.thread.providerInstanceId !== source.providerInstanceId)
      return yield* skip("provider-changed");
    // A turn that keeps crashing the server would otherwise restart it forever.
    let chainLength = 0;
    const loopWindowStart =
      DateTime.toEpochMillis(source.completedAt ?? source.requestedAt) -
      CONTINUATION_LOOP_WINDOW_MS;
    for (
      let run: OrchestrationV2Run | undefined = source;
      run?.restartContinuationOfRunId !== undefined && chainLength < MAX_CONTINUATION_CHAIN;
      run = projection.runs.find((candidate) => candidate.id === run?.restartContinuationOfRunId)
    ) {
      if (DateTime.toEpochMillis(run.requestedAt) < loopWindowStart) break;
      chainLength += 1;
    }
    if (
      input.processLossCount === undefined
        ? chainLength >= MAX_CONTINUATION_CHAIN
        : input.processLossCount > MAX_CONTINUATION_CHAIN
    ) {
      return yield* Effect.logWarning("orchestration-v2.restart-continuation.skipped", {
        ...ids,
        reason: "restart-limit",
      });
    }
    if (yield* restartStopRequested(threads.getThreadRecords, projection.thread, source))
      return yield* skip("stop-requested");
    const sourceMessage = (yield* threads.getThreadRecords(input.threadId, ["messages"], {
      messageIds: [source.userMessageId],
    })).messages.find((message) => message.id === source.userMessageId);
    // A held Claude is still compacting, so sending it again would compact twice.
    const compact =
      sourceMessage && !held && isCompactionCommandMessage(sourceMessage)
        ? sourceMessage
        : undefined;
    if (sourceMessage && isNativeMaintenanceCommand(sourceMessage) && (!compact || settled))
      return yield* skip("maintenance-command");
    // With nothing waiting, this /compact only pays off while the cache it was sent to beat is warm.
    if (
      compact &&
      idleCompactionOf(compact) === "beforeCacheExpires" &&
      !projection.runs.some(
        (run) => run.status === "queued" && input.unheldQueuedRunIds?.includes(run.id),
      ) &&
      !isPromptCacheWarm(
        projection.providerTurns,
        source.providerThreadId,
        DateTime.toEpochMillis(yield* DateTime.now),
      )
    )
      return yield* skip("prompt-cache-expired");
    const note = restartContinuationNote(
      source,
      projection.runs,
      projection.providerTurns,
      projection.attempts,
    );
    const noteText =
      note.work.length === 0
        ? undefined
        : restartCancelledBackgroundWorkNote(note.work, input.cause);
    let continuePrompt = CONTINUE_PROMPT;
    if (!held && !note.settled && input.cause !== "provider_exit") {
      const untold = [source];
      for (
        let run: OrchestrationV2Run | undefined = source;
        run?.restartContinuationOfRunId !== undefined &&
        untold.length <= MAX_CONTINUATION_CHAIN &&
        !projection.providerTurns.some(
          (turn) => turn.runAttemptId === run?.activeAttemptId && isDeliveredProviderTurn(turn),
        );
      ) {
        const continued: RunId = run.restartContinuationOfRunId;
        run = projection.runs.find(({ id }) => id === continued);
        if (run !== undefined) untold.push(run);
      }
      const cut = yield* cutCalls(threads.getThreadRecords, input.threadId, untold);
      const { driver } =
        projection.providerThreads.find(({ id }) => id === source.providerThreadId) ?? {};
      if (cut.length > 0) continuePrompt = continueAfterCutPrompt(cut);
      else if (driver === CLAUDE_PROVIDER) continuePrompt = CONTINUE_AFTER_CLEAN_STOP_PROMPT;
    }
    const text = held
      ? "T3 Code restarted. Claude kept working."
      : noteText === undefined
        ? continuePrompt
        : note.settled
          ? noteText
          : `${noteText}\n\n${continuePrompt}`;
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`command:restart-continuation:${input.sourceRunId}`),
        threadId: input.threadId,
        messageId,
        text: compact?.text ?? text,
        idleCompaction: compact && idleCompactionOf(compact),
        notification: compact
          ? undefined
          : {
              source: { kind: "system" },
              outcome: "updated",
              summary: held
                ? "T3 Code restarted and Claude kept working"
                : input.cause === "provider_exit"
                  ? "The agent runtime exited and stopped background work"
                  : note.settled
                    ? "T3 Code restarted and stopped background work"
                    : "T3 Code restarted and resumed this turn",
              detail: text,
            },
        attachments: [],
        modelSelection: source.modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: compact?.createdBy ?? "agent",
        // A client send would release all holds. An agent's source distinguishes manual and idle compactions.
        // The adapter sends nothing for a "provider" message: it reads what the CLI already wrote.
        creationSource: held
          ? "provider"
          : compact?.createdBy === "agent"
            ? compact.creationSource
            : "server",
        restartContinuationOfRunId: input.sourceRunId,
      })
      .pipe(
        Effect.flatMap(({ storedEvents, replayed }) => {
          if (replayed) return skip("command-replayed");
          // A stale command can be accepted with only a metadata update.
          const created = storedEvents.find(
            ({ event }) =>
              event.type === "run.created" &&
              event.payload.restartContinuationOfRunId === source.id,
          );
          if (!created) return skip("no-run-created");
          return Effect.logInfo("orchestration-v2.restart-continuation.dispatched", {
            ...ids,
            runId: created.event.runId,
          });
        }),
        // Disabled instances, and threads above a policy ceiling, cannot resume; still run success
        // cleanup so delegated children recover without futile retries.
        Effect.catchTags({
          ThreadManagementProviderInstanceDisabledError: () => skip("instance-disabled"),
          OrchestratorRuntimeModeAboveCeilingError: () => skip("above-ceiling"),
        }),
      );
  },
  // Declined child continuations still owe parent results; existing continuation runs settle them instead.
  (effect, input) =>
    effect.pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const threads = yield* ThreadManagementService.ThreadManagementService;
          yield* threads.recoverDelegatedTask(input.threadId, { sourceRunId: input.sourceRunId });
        }),
      ),
    ),
);
