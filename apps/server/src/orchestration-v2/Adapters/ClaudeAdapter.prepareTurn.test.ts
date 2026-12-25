import type * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import {
  ClaudeSdkFrames,
  type FakeClaudeQueryOptions,
  makeFakeClaudeQueryRunner,
} from "./ClaudeQueryFake.ts";

const layerAdapterTest = AdapterHarness.testLayer();
const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const CLAUDE_TEST_MODEL_SELECTION: ModelSelection = {
  instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
  model: "claude-sonnet-4-6",
  options: [{ id: "effort", value: "ultrathink" }],
};
const CLAUDE_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});
const NATIVE_SESSION = "11111111-1111-4111-8111-111111111111";
const NOOP_RESOLVE_SETTINGS: typeof ClaudeSdk.resolveSettings = async () => ({
  effective: {},
  provenance: {},
  sources: [],
});

const makePrepareTurnHarness = Effect.fn("ClaudeAdapter.prepareTurn.test.makeHarness")(function* (
  options: {
    readonly environment?: NodeJS.ProcessEnv;
    readonly query?: FakeClaudeQueryOptions;
    readonly promptSuggestions?: Effect.Effect<boolean>;
  } = {},
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-v2-" });
  const fake = yield* makeFakeClaudeQueryRunner({
    sessionId: NATIVE_SESSION,
    manual: true,
    ...options.query,
  });
  const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
    instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
    settings: DEFAULT_CLAUDE_SETTINGS,
    environment: options.environment ?? {},
    attachmentsDir,
    fileSystem,
    path,
    random,
    idAllocator,
    queryRunner: fake.runner,
    resolveSettings: NOOP_RESOLVE_SETTINGS,
    continuationRequests: { offer: () => Effect.void },
  });
  const threadId = ThreadId.make("thread-claude-prepare-test");
  const harness = yield* AdapterHarness.open(adapter, {
    threadId,
    providerSessionId: ProviderSessionId.make("provider-session-claude-prepare-test"),
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
    promptSuggestions: options.promptSuggestions ?? Effect.succeed(false),
    backgroundCompaction: Effect.succeed(false),
  });
  const thread = yield* harness.ensureThread({
    threadId,
    title: "Claude prepareTurn test thread",
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
  });
  let nextOrdinal = 0;
  const startTurn = (
    text: string,
    opts: {
      readonly providerTurnOrdinal?: number;
      readonly nativeThreadHasTurns?: boolean;
      readonly createdBy?: "user" | "agent";
      readonly creationSource?: "web" | "mcp" | "provider";
    } = {},
  ) =>
    Effect.gen(function* () {
      const ordinal = opts.providerTurnOrdinal ?? ++nextOrdinal;
      const attemptId = RunAttemptId.make(`attempt-${threadId}-${ordinal}`);
      const runId = RunId.make(`run-${attemptId}`);
      return yield* harness.session.startTurn({
        appThread: thread.appThread,
        threadId,
        providerThread: thread.currentProviderThread(),
        runId,
        attemptId,
        runOrdinal: ordinal,
        rootNodeId: NodeId.make(`node-${attemptId}`),
        providerTurnOrdinal: ordinal,
        ...(opts.nativeThreadHasTurns === undefined
          ? {}
          : { nativeThreadHasTurns: opts.nativeThreadHasTurns }),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        message: {
          messageId: MessageId.make(`msg-${attemptId}`),
          text,
          attachments: [],
          createdBy: opts.createdBy ?? "user",
          creationSource: opts.creationSource ?? "web",
        },
      });
    });

  return {
    claude: fake.controller,
    runtime: harness.session,
    thread,
    threadId,
    get providerThread() {
      return thread.currentProviderThread();
    },
    startTurn,
    finishTurn: () => fake.controller.emitAndWait(ClaudeSdkFrames.result({ result: "done" })),
  };
});

describe("ClaudeAdapter prepareTurn", () => {
  it.effect("a turn runs on the process prepared for it", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-ahead-" });
      const projectDir = path.join(configDir, "projects", "-workspace");
      yield* fileSystem.makeDirectory(projectDir, { recursive: true });
      yield* fileSystem.writeFileString(
        path.join(projectDir, "native-thread-ahead.jsonl"),
        `{"type":"user","message":{"role":"user","content":"hello"},"sessionId":"native-thread-ahead"}\n`,
      );
      const h = yield* makePrepareTurnHarness({
        environment: { CLAUDE_CONFIG_DIR: configDir },
        query: { sessionId: "native-thread-ahead" },
      });
      yield* h.runtime.prepareTurn!({
        appThread: h.thread.appThread,
        threadId: h.threadId,
        providerThread: h.providerThread,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      assert.equal(h.claude.processCount(), 1);
      yield* h.startTurn("continue", { providerTurnOrdinal: 2, nativeThreadHasTurns: true });
      assert.equal(h.claude.processCount(), 1);
      assert.equal(h.claude.latestOptions()?.resume, "native-thread-ahead");
    }).pipe(Effect.provide(layerAdapterTest)),
  );

  it.effect("a message written after an agent's runs on the process prepared for it", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-ahead-" });
      const projectDir = path.join(configDir, "projects", "-workspace");
      yield* fileSystem.makeDirectory(projectDir, { recursive: true });
      yield* fileSystem.writeFileString(
        path.join(projectDir, "native-thread-ahead.jsonl"),
        `{"type":"user","message":{"role":"user","content":"hello"},"sessionId":"native-thread-ahead"}\n`,
      );
      const h = yield* makePrepareTurnHarness({
        environment: { CLAUDE_CONFIG_DIR: configDir },
        promptSuggestions: Effect.succeed(true),
        query: { sessionId: "native-thread-ahead" },
      });
      const prepare = h.runtime.prepareTurn!({
        appThread: h.thread.appThread,
        threadId: h.threadId,
        providerThread: h.providerThread,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const later = { providerTurnOrdinal: 2, nativeThreadHasTurns: true } as const;
      yield* h.startTurn("report", { ...later, createdBy: "agent", creationSource: "mcp" });
      yield* h.finishTurn();
      assert.isFalse(h.claude.latestOptions()?.promptSuggestions);
      yield* prepare;
      assert.equal(h.claude.processCount(), 2);
      assert.isTrue(h.claude.latestOptions()?.promptSuggestions);
      yield* prepare;
      yield* h.startTurn("continue", { ...later, providerTurnOrdinal: 3 });
      assert.equal(h.claude.processCount(), 2);
      assert.equal(h.claude.latestOptions()?.resume, "native-thread-ahead");
    }).pipe(Effect.provide(layerAdapterTest)),
  );
});
