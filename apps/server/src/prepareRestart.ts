import { AuthEnvironmentMaintainScope } from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts/orchestrationV2";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as KeepAwake from "./background/KeepAwake.ts";
import { eventStreamResponse } from "./eventStreamResponse.ts";
import { CLAUDE_PROVIDER } from "./orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import {
  type ClaudeToolCall,
  ClaudeToolHold,
  isT3Tool,
  TOOL_HOLD_LIMIT,
} from "./orchestration-v2/Adapters/claudeToolHold.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import { cancelledRosterTaskWork } from "./orchestration-v2/RestartBackgroundNote.ts";
import { restartContinuationRun } from "./orchestration-v2/RestartContinuation.ts";
import { RestartGate } from "./restartGate.ts";
import * as AgentHolder from "./process/agentHolder.ts";
import * as ServerSettings from "./serverSettings.ts";

export const PREPARE_RESTART_ROUTE = "/api/restart/prepare";

export const PrepareRestartInput = Schema.Struct({
  /** How long to wait for `atRisk` before it decides without them. */
  waitMs: Schema.Finite,
  /** Then report ready and let the restart cut them off, instead of giving up. */
  readyAnyway: Schema.Boolean,
  /** How long calls stay held after `ready`, for the caller to stop the server. */
  holdMs: Schema.Finite,
});

export const PrepareRestartStatus = Schema.Struct({
  state: Schema.Literals(["waiting", "ready", "gave-up"]),
  /** What a restart would cut halfway. It is never ready before these end. */
  running: Schema.Array(Schema.String),
  /** What would end with the server and not continue by itself. */
  atRisk: Schema.Array(Schema.String),
});
export type PrepareRestartStatus = typeof PrepareRestartStatus.Type;
const sameStatus = Schema.toEquivalence(PrepareRestartStatus);

// With TOOL_HOLD_LIMIT it stays under the time Claude Code gives a held call.
const MAX_HOLD_AFTER_READY_MS = Duration.toMillis("30 minutes");

interface AtRisk {
  readonly text: string;
  /** It waits for a held call, so waiting longer cannot help. */
  readonly stuck: boolean;
}

const describeCall = ({ tool, input }: ClaudeToolCall) => {
  const detail =
    Predicate.hasProperty(input, "command") && Predicate.isString(input.command)
      ? input.command
      : undefined;
  if (detail === undefined) return `runs ${tool}`;
  const line = detail.trim().split("\n", 1)[0] ?? "";
  return `runs ${tool}: ${line.length > 100 ? `${graphemePrefix(line, 99)}…` : line}`;
};

// Includes the shells and dev servers `restartBlockedThreads` leaves out.
const threadsWithBackgroundTasks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ readonly threadId: string }>`
    SELECT provider_thread.thread_id AS "threadId"
    FROM orchestration_v2_projection_provider_threads AS provider_thread
      INDEXED BY orchestration_v2_projection_provider_threads_pending_tasks_idx
    JOIN orchestration_v2_projection_threads AS thread USING (thread_id)
    WHERE (CASE WHEN json_valid(provider_thread.payload_json)
           THEN json_array_length(provider_thread.payload_json, '$.pendingBackgroundTasks') > 0
           ELSE 0 END)
      AND thread.deleted_at IS NULL
  `;
});

export const make = Effect.fn("prepareRestart.make")(function* () {
  const toolHold = yield* ClaudeToolHold;
  const holders = yield* AgentHolder.AgentHolders;
  const restartGate = yield* RestartGate;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const sql = yield* SqlClient.SqlClient;
  const serverScope = yield* Effect.scope;
  const workChanges = yield* KeepAwake.activeWork(Effect.void, KeepAwake.changesRestartBlockers);

  const survey = Effect.gen(function* () {
    const blocked = yield* KeepAwake.restartBlockedThreads;
    const needsInput = new Set(
      blocked.flatMap((row) => (row.needsInput === 1 ? row.threadId : [])),
    );
    const { running: calls, held } = toolHold.calls();
    const settings = yield* serverSettings.getSettings;
    const now = yield* DateTime.now;
    const running: string[] = [];
    const finishing = new Set<string>();
    let backgroundTasks = 0;
    const atRisk: AtRisk[] = [];
    const threadIds = new Set([
      ...blocked.map(({ threadId }) => threadId),
      ...(yield* threadsWithBackgroundTasks).map(({ threadId }) => threadId),
      ...calls.map(({ threadId }) => threadId),
    ]);
    const blockedIds = new Set(blocked.map(({ threadId }) => threadId));
    // This server has not taken over the agents that outlived the last one, so it cannot hold them.
    for (const id of toolHold.isShutdownHeld() ? (holders?.heldThreads() ?? []) : []) {
      running.push("an agent is still reconnecting");
      finishing.add(id);
    }
    for (const id of threadIds) {
      const earlier = running.length;
      const threadId = ThreadId.make(id);
      const outlives = holders?.isHeld(id) === true && !blockedIds.has(id);
      // Its agent outlives the server. Only a call this server answers would be cut.
      if (outlives && !calls.some((call) => call.threadId === id && isT3Tool(call.tool))) continue;
      const projection = yield* projections.getRuntimeRecoveryProjection(threadId);
      const name = `"${projection.thread.title}"`;
      const ownCalls = calls.filter(
        (call) => call.threadId === threadId && (!outlives || isT3Tool(call.tool)),
      );
      running.push(...ownCalls.map((call) => `${name} ${describeCall(call)}`));
      if (outlives) continue;

      const subagentHeld = held.some(
        (call) => call.threadId === threadId && call.agentId !== undefined,
      );
      const risks: AtRisk[] = [];
      if (needsInput.has(id)) risks.push({ text: "waits for your answer", stuck: false });
      const tasks = projection.providerThreads.flatMap(
        (providerThread) => providerThread.pendingBackgroundTasks ?? [],
      );
      for (const task of tasks) {
        const work = cancelledRosterTaskWork(task);
        const subagent = work.kind === "subagent";
        if (!subagent) backgroundTasks += 1;
        risks.push({
          text: `has a ${subagent ? "subagent" : `background ${work.kind}`}: ${work.label}`,
          stuck: subagent && subagentHeld,
        });
      }
      const listed = new Set(tasks.map(({ taskId }) => taskId));
      for (const subagent of projection.subagents) {
        if (
          subagent.origin === "provider_native" &&
          isOrchestrationV2WorkActive(subagent.status) &&
          !listed.has(subagent.nativeTaskRef?.nativeId ?? "")
        ) {
          risks.push({
            text: `has a subagent: ${subagent.title ?? graphemePrefix(subagent.prompt, 80)}`,
            stuck: subagentHeld,
          });
        }
      }
      if (projection.runs.some((run) => run.status === "queued" && run.queueHeld !== true)) {
        risks.push({ text: "has a queued message, which the restart would pause", stuck: false });
      }

      const run = projection.runs.find(
        ({ status }) =>
          status === "preparing" ||
          status === "starting" ||
          status === "running" ||
          status === "waiting",
      );
      if (run !== undefined) {
        const driver = projection.providerThreads.find(
          (providerThread) => providerThread.id === run.providerThreadId,
        )?.driver;
        if (run.status === "preparing" || run.status === "starting") {
          running.push(`${name} is starting a turn`);
        } else if (driver !== CLAUDE_PROVIDER) {
          // Only Claude Code can hold a call, so another agent may have a command running.
          running.push(`${name} is working, and only Claude can stop between two tool calls`);
        } else if (risks.length === 0) {
          const { continueThreadsAfterServerUpdate } = resolveProjectSettings(
            settings,
            projection.thread.projectId,
          ).settings;
          if (run.status === "waiting") running.push(`${name} is finishing a turn`);
          else if (!continueThreadsAfterServerUpdate) {
            risks.push({
              text: "would not continue: Continue threads after restarts is off",
              stuck: true,
            });
          } else if (restartContinuationRun(projection, now) === undefined) {
            risks.push({ text: "would not continue by itself after a restart", stuck: false });
          }
        }
      }
      if (running.length > earlier) finishing.add(id);
      atRisk.push(...risks.map(({ text, stuck }) => ({ text: `${name} ${text}`, stuck })));
    }
    return { running, atRisk, threads: finishing.size, backgroundTasks };
  }).pipe(Effect.provideService(SqlClient.SqlClient, sql));

  /**
   * Holds every new Claude tool call until `hold` closes and reports what stopping would still cut
   * off, ending with `ready` or `gave-up`.
   */
  const settle = (
    input: Pick<typeof PrepareRestartInput.Type, "waitMs" | "readyAnyway">,
    toolCalls: typeof toolHold.hold,
    hold: Scope.Closeable,
  ) =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* toolCalls.pipe(Scope.provide(hold));
        let overdue = false;
        let expired = false;

        const look = Effect.gen(function* () {
          const { running, atRisk, threads, backgroundTasks } = yield* survey;
          let state: PrepareRestartStatus["state"] = "waiting";
          if (
            running.length === 0 &&
            (atRisk.length === 0 ||
              (input.readyAnyway && (overdue || atRisk.every(({ stuck }) => stuck))))
          ) {
            state = "ready";
          } else if (
            expired ||
            (!input.readyAnyway &&
              atRisk.length > 0 &&
              (overdue || atRisk.some(({ stuck }) => stuck)))
          ) {
            state = "gave-up";
          }
          return {
            state,
            running,
            atRisk: atRisk.map(({ text }) => text),
            threads,
            backgroundTasks,
          };
        });

        const check = Effect.gen(function* () {
          while (true) {
            const status = yield* look;
            if (status.state !== "ready") return status;
            // Look again with the gate closed: a turn can start between the look and the stop.
            const gate = yield* Scope.fork(hold);
            const paused = yield* restartGate.pause.pipe(
              Scope.provide(gate),
              Effect.timeoutOption("1 second"),
            );
            const settled = yield* look;
            if (Option.isSome(paused) && settled.state === "ready") return settled;
            yield* Scope.close(gate, Exit.void);
            yield* Effect.sleep("1 second");
          }
        });

        return Stream.mergeAll(
          [
            workChanges,
            toolHold.changes,
            Stream.fromEffect(
              Effect.map(Effect.sleep(input.waitMs), () => {
                overdue = true;
              }),
            ),
            Stream.fromEffect(
              Effect.map(Effect.sleep(TOOL_HOLD_LIMIT), () => {
                expired = true;
              }),
            ),
          ],
          { concurrency: "unbounded" },
        ).pipe(
          Stream.buffer({ capacity: 1, strategy: "sliding" }),
          Stream.mapEffect(() => check),
          Stream.changesWith((before, after) => sameStatus(before, after)),
          Stream.takeUntil(({ state }) => state !== "waiting"),
        );
      }),
    );

  /** `settle` for a restart. The hold ends with the stream, or `holdMs` after `ready`. */
  const prepare = (input: typeof PrepareRestartInput.Type) =>
    Stream.unwrap(
      Effect.gen(function* () {
        let ready = false;
        const hold = yield* Effect.acquireRelease(Scope.make(), (scope, exit) =>
          ready
            ? // The server stopping interrupts this sleep, so it never starts a call it would cut.
              Effect.sleep(Math.min(input.holdMs, MAX_HOLD_AFTER_READY_MS)).pipe(
                Effect.andThen(Scope.close(scope, exit)),
                Effect.forkIn(serverScope),
              )
            : Scope.close(scope, exit),
        );
        return settle(input, toolHold.hold, hold).pipe(
          Stream.map(({ state, running, atRisk }) => {
            ready = state === "ready";
            return { state, running, atRisk };
          }),
        );
      }),
    );
  return { prepare, settle };
});

const encodeStatus = Schema.encodeEffect(Schema.fromJsonString(PrepareRestartStatus));

export const layer = Layer.unwrap(
  Effect.map(make(), ({ prepare }) =>
    HttpRouter.add(
      "POST",
      PREPARE_RESTART_ROUTE,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
        if (Option.isNone(session)) return HttpServerResponse.empty({ status: 401 });
        if (!session.value.scopes.includes(AuthEnvironmentMaintainScope)) {
          return HttpServerResponse.empty({ status: 403 });
        }
        const input = yield* HttpServerRequest.schemaBodyJson(PrepareRestartInput).pipe(
          Effect.option,
        );
        if (Option.isNone(input)) return HttpServerResponse.empty({ status: 400 });
        return eventStreamResponse(
          prepare(input.value).pipe(
            // The caller reads an end without a last state as a failure.
            Stream.catchCause((cause) =>
              Stream.fromEffectDrain(Effect.logWarning("Could not prepare a restart", { cause })),
            ),
          ),
          encodeStatus,
        );
      }),
    ),
  ),
);
