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
import * as TestClock from "effect/testing/TestClock";

import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import { CLAUDE_CALL_MOVED_FOR_STEER } from "./claudeMoveNotice.ts";
import { ClaudeSdkFrames, makeFakeClaudeQueryRunner } from "./ClaudeQueryFake.ts";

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

describe("ClaudeAdapter clear move notice", () => {
  it.effect("explains a steer-driven background move and strips backgroundedByUser", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const random = yield* SecureRandom.SecureRandom;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-v2-" });
      const fake = yield* makeFakeClaudeQueryRunner({
        sessionId: NATIVE_SESSION,
        manual: true,
        onBackgroundTasks: () => Effect.succeed(true),
      });
      const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
        instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CLAUDE_SETTINGS,
        environment: {},
        attachmentsDir,
        fileSystem,
        path,
        random,
        idAllocator,
        queryRunner: fake.runner,
        resolveSettings: NOOP_RESOLVE_SETTINGS,
        continuationRequests: { offer: () => Effect.void },
      });
      const threadId = ThreadId.make("thread-claude-move-notice");
      const harness = yield* AdapterHarness.open(adapter, {
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-move-notice"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        promptSuggestions: Effect.succeed(false),
        backgroundCompaction: Effect.succeed(false),
      });
      const thread = yield* harness.ensureThread({
        threadId,
        title: "Move notice thread",
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const attemptId = RunAttemptId.make("attempt-move-notice-1");
      const runId = RunId.make("run-move-notice-1");
      const providerThread = thread.currentProviderThread();
      yield* harness.session.startTurn({
        appThread: thread.appThread,
        threadId,
        providerThread,
        runId,
        attemptId,
        runOrdinal: 1,
        rootNodeId: NodeId.make("node-move-notice-1"),
        providerTurnOrdinal: 1,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        message: {
          messageId: MessageId.make("msg-move-notice-1"),
          text: "Run command.",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
      });
      yield* fake.controller.emitAndWait(
        ClaudeSdkFrames.assistantToolUse({
          id: "toolu-moved",
          name: "Bash",
          input: { command: "sleep 30" },
        }),
      );
      yield* harness.session.steerTurn({
        threadId,
        runId,
        providerThread: thread.currentProviderThread(),
        providerTurnId: idAllocator.derive.providerTurn({
          driver: ClaudeAdapter.CLAUDE_PROVIDER,
          nativeTurnId: `turn:${attemptId}`,
        }),
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make("msg-steer-1"),
          text: "Stop and check.",
          attachments: [],
        },
      });
      yield* TestClock.adjust("5 seconds");

      const afterTool = (id: string, response: Record<string, unknown>) =>
        Effect.promise((signal) =>
          fake.controller.latestOptions()!.hooks!.PostToolUse![0]!.hooks[0]!(
            {
              hook_event_name: "PostToolUse",
              session_id: NATIVE_SESSION,
              transcript_path: "",
              cwd: "/",
              tool_name: "Bash",
              tool_input: {},
              tool_response: response,
              tool_use_id: id,
            },
            id,
            { signal },
          ),
        );

      const moved = { stdout: "", backgroundTaskId: "job-1" };
      const explained = yield* afterTool("toolu-moved", {
        ...moved,
        backgroundedByUser: true,
      });
      assert.deepNestedInclude(explained, {
        "hookSpecificOutput.additionalContext": CLAUDE_CALL_MOVED_FOR_STEER,
        "hookSpecificOutput.updatedToolOutput": moved,
      });
      assert.deepEqual(yield* afterTool("toolu-moved", { stdout: "done" }), {});
    }).pipe(Effect.provide(layerAdapterTest)),
  );
});
