import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ClaudeToolHold from "./orchestration-v2/Adapters/claudeToolHold.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as OrchestrationEventStore from "./persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as PrepareRestart from "./prepareRestart.ts";
import * as RestartGate from "./restartGate.ts";
import * as ServerSettings from "./serverSettings.ts";

const AT = "2026-12-01T00:00:00.000Z";
const layer = Layer.mergeAll(
  OrchestrationEventStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
  ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
);

/** One idle thread that left a command running in the background. */
const makeHarness = Effect.fn("test.makePrepareRestartHarness")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const task = { taskId: "shell-1", kind: "command", description: "npm test" };
  yield* sql`INSERT INTO orchestration_v2_projection_threads (
    thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
    created_at, updated_at, payload_json
  ) VALUES ('thread-1', 'project-1', 'Checks', 'claudeAgent', 'full-access', 'default', ${AT}, ${AT}, '{}')`;
  yield* sql`INSERT INTO orchestration_v2_projection_provider_threads (
    provider_thread_id, thread_id, provider, status, updated_at, payload_json
  ) VALUES ('native-1', 'thread-1', 'claudeAgent', 'idle', ${AT},
    ${`{"pendingBackgroundTasks":[{"taskId":"shell-1","kind":"command"}]}`})`;
  const hold = ClaudeToolHold.make();
  const gate = RestartGate.make();
  const { prepare } = yield* PrepareRestart.make().pipe(
    Effect.provideService(ClaudeToolHold.ClaudeToolHold, hold),
    Effect.provideService(RestartGate.RestartGate, gate),
    Effect.provideService(ProjectionStore.ProjectionStoreV2, {
      getRuntimeRecoveryProjection: () =>
        Effect.succeed({
          thread: { title: "Checks", projectId: "project-1" },
          providerThreads: [{ pendingBackgroundTasks: [task] }],
          subagents: [],
          runs: [],
        }),
    } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
  );
  const states = yield* Queue.unbounded<PrepareRestart.PrepareRestartStatus>();
  return {
    states,
    start: (readyAnyway: boolean) =>
      prepare({ waitMs: 60_000, readyAnyway, holdMs: 30_000 }).pipe(
        Stream.runForEach((state) => Queue.offer(states, state)),
        Effect.forkScoped,
      ),
    /** Asks to start a Claude tool call, and a turn. Each fiber ends once it may. */
    startWork: Effect.gen(function* () {
      const call = hold.session("thread-1" as never).beforeTool.hooks[0]!;
      const input = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "call-1" };
      const tool = yield* Effect.promise(() =>
        call(input as never, "call-1", { signal: new AbortController().signal }),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      const turn = yield* gate
        .admit(Effect.void)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      return { tool, turn };
    }),
  };
});

it.effect("names what a restart would lose, then gives up and lets held calls start", () =>
  Effect.gen(function* () {
    const { states, start, startWork } = yield* makeHarness();
    const request = yield* start(false);
    expect(yield* Queue.take(states)).toEqual({
      state: "waiting",
      running: [],
      atRisk: [expect.stringContaining("npm test")],
    });
    const { tool, turn } = yield* startWork;
    // A turn may start while the restart waits, or a person could not answer a question.
    yield* Fiber.join(turn);
    expect(tool.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("1 minute");
    expect(yield* Queue.take(states)).toMatchObject({ state: "gave-up" });
    yield* Fiber.join(request);
    yield* Fiber.join(tool);
  }).pipe(Effect.provide(layer)),
);

it.effect("starts nothing after ready until the time to stop the server is over", () =>
  Effect.gen(function* () {
    const { states, start, startWork } = yield* makeHarness();
    const request = yield* start(true);
    yield* Queue.take(states);
    yield* TestClock.adjust("1 minute");
    expect(yield* Queue.take(states)).toMatchObject({ state: "ready" });
    yield* Fiber.join(request);
    const { tool, turn } = yield* startWork;
    yield* TestClock.adjust("29 seconds");
    expect(tool.pollUnsafe()).toBeUndefined();
    expect(turn.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("1 second");
    yield* Fiber.join(tool);
    yield* Fiber.join(turn);
  }).pipe(Effect.provide(layer)),
);

it.effect("a requester that goes away lets held calls start", () =>
  Effect.gen(function* () {
    const { states, start, startWork } = yield* makeHarness();
    const request = yield* start(false);
    yield* Queue.take(states);
    const { tool } = yield* startWork;
    expect(tool.pollUnsafe()).toBeUndefined();
    yield* Fiber.interrupt(request);
    yield* Fiber.join(tool);
  }).pipe(Effect.provide(layer)),
);
