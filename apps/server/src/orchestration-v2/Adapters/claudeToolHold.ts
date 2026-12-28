// oxlint-disable effecttsgo/node-builtin-import -- the hook must save a held call before it answers.
import * as NodeFS from "node:fs";

import type {
  CanUseTool,
  HookCallbackMatcher,
  SDKMessage,
  SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

/** The longest a caller may keep `hold`. Claude Code gives up on a call at its own limit below. */
export const TOOL_HOLD_LIMIT = Duration.hours(2);
// Claude Code reports a call as not run once its hook takes longer than this; 60 seconds by default.
const HOOK_TIMEOUT_SECONDS = 3 * 60 * 60;

/** Calls that only wait for other agents, whose own calls are held, or for a person. */
const WAITING_TOOLS: ReadonlySet<string> = new Set([
  "Agent",
  "Task",
  "Skill",
  "TaskOutput",
  "mcp__t3-code__delegate_task",
  "mcp__t3-code__task_status",
  "mcp__t3-code__t3_thread_wait",
  "mcp__t3-code__t3_background_wait",
  "mcp__t3-code__request_secret",
]);

export const isWaitingTool = (tool: string) => WAITING_TOOLS.has(tool);

/** T3 Code's own tools, whose calls the server answers. */
export const isT3Tool = (tool: string) => tool.startsWith("mcp__t3-code__");

export interface ClaudeToolCall {
  readonly threadId: ThreadId;
  readonly tool: string;
  readonly input: unknown;
  /** The subagent that made the call. */
  readonly agentId: string | undefined;
}

export const make = () => {
  const running = new Map<string, ClaudeToolCall>();
  const held = new Map<string, { readonly call: ClaudeToolCall; readonly start: () => void }>();
  const listeners = new Set<() => void>();
  let holds = 0;
  let shutdownHolds = 0;
  let stopping = false;
  /** Calls a hold kept from starting, here or in the server before this one. */
  let neverStarted = new Set<string>();
  let savePath: string | undefined;
  const save = () => {
    if (savePath === undefined) return;
    try {
      // Renamed into place, because the computer may lose power at any moment from here.
      NodeFS.writeFileSync(`${savePath}.pending`, JSON.stringify([...neverStarted]));
      NodeFS.renameSync(`${savePath}.pending`, savePath);
    } catch {}
  };
  const changed = () => {
    for (const listener of listeners) listener();
  };

  const begin = (
    id: string,
    call: ClaudeToolCall,
    signal: AbortSignal,
    kill: () => void,
    outlives: () => boolean,
  ) => {
    const run = () => {
      if (!WAITING_TOOLS.has(call.tool)) running.set(id, call);
    };
    if (holds === 0 || (!isT3Tool(call.tool) && outlives())) {
      run();
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const settle = () => {
        signal.removeEventListener("abort", settle);
        held.delete(id);
        if (!(signal.aborted && stopping) && neverStarted.delete(id)) save();
        if (!signal.aborted) run();
        // The SDK aborts right before it tells Claude Code to end, which would record the call as
        // refused by the user. Killed, it leaves no result, and the resumed session reads the call
        // as cut off.
        else if (stopping) kill();
        changed();
        resolve();
      };
      held.set(id, { call, start: settle });
      neverStarted.add(id);
      save();
      signal.addEventListener("abort", settle);
      if (signal.aborted) settle();
      changed();
    });
  };

  /**
   * One Claude process: its calls, from before each starts until its result arrives. While it
   * `outlives` the server, a hold stops only calls to T3 Code.
   */
  const session = (threadId: ThreadId, outlives: () => boolean = () => false) => {
    const own = new Set<string>();
    let cli: Pick<SpawnedProcess, "kill"> | undefined;
    const kill = () => void cli?.kill("SIGKILL");
    const finish = (id: string) => {
      own.delete(id);
      if (running.delete(id)) changed();
    };
    const finishAgent = (agentId: string | undefined) => {
      for (const id of own) if (running.get(id)?.agentId === agentId) finish(id);
    };
    const beforeTool: HookCallbackMatcher = {
      timeout: HOOK_TIMEOUT_SECONDS,
      hooks: [
        async (input, _toolUseId, { signal }) => {
          if (input.hook_event_name !== "PreToolUse") return {};
          // Claude Code sends no results for a subagent's own subagents. An agent's next call
          // means its earlier ones ended, except reads that ran beside it.
          if (holds > 0 && input.agent_id !== undefined) finishAgent(input.agent_id);
          own.add(input.tool_use_id);
          await begin(
            input.tool_use_id,
            {
              threadId,
              tool: input.tool_name,
              input: input.tool_input,
              agentId: input.agent_id,
            },
            signal,
            kill,
            outlives,
          );
          return {};
        },
      ],
    };
    return {
      beforeTool,
      /** A call does not run while a person decides on it, and a hold that began since stops it. */
      askingPermission:
        (canUseTool: CanUseTool): CanUseTool =>
        async (tool, input, options) => {
          const call = running.get(options.toolUseID);
          if (call === undefined) return canUseTool(tool, input, options);
          running.delete(options.toolUseID);
          changed();
          const result = await canUseTool(tool, input, options);
          if (result?.behavior !== "allow") return result;
          // Its result is the person's answer, which a restart must not lose.
          if (tool === "AskUserQuestion") running.set(options.toolUseID, call);
          else await begin(options.toolUseID, call, options.signal, kill, outlives);
          return result;
        },
      observe: (message: SDKMessage) => {
        if (message.type === "user" && typeof message.message.content !== "string") {
          for (const block of message.message.content) {
            if (block.type === "tool_result") finish(block.tool_use_id);
          }
        } else if (message.type === "result") finishAgent(undefined);
        else if (message.type === "system" && message.subtype === "task_notification") {
          finishAgent(message.task_id);
        }
      },
      spawned: (process: Pick<SpawnedProcess, "kill">) => {
        cli = process;
      },
      closed: () => {
        for (const id of own) finish(id);
      },
    };
  };

  const holdUntilClosed = (shutdown: boolean) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const onStop = () => {
          stopping = true;
        };
        process.on("SIGINT", onStop).on("SIGTERM", onStop);
        if (holds === 0) neverStarted.clear();
        holds += 1;
        if (shutdown) shutdownHolds += 1;
        return onStop;
      }),
      (onStop) =>
        Effect.sync(() => {
          process.off("SIGINT", onStop).off("SIGTERM", onStop);
          // This scope also closes with the server, which must not start what it is about to cut.
          if (stopping) return;
          holds -= 1;
          if (shutdown) shutdownHolds -= 1;
          if (holds === 0) for (const { start } of Array.from(held.values())) start();
        }),
    );

  return {
    session,
    /** Calls that run now, and calls that wait for the hold to end. */
    calls: () => ({
      running: Array.from(running.values()),
      held: Array.from(held.values(), ({ call }) => call),
    }),
    changes: Stream.callback<void>(
      (queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const listener = () => void Queue.offerUnsafe(queue, undefined);
            listeners.add(listener);
            return listener;
          }),
          (listener) => Effect.sync(() => void listeners.delete(listener)),
        ),
      { bufferSize: 1, strategy: "sliding" },
    ),
    /** Lets running calls finish and starts no other in any session until the scope closes. */
    hold: holdUntilClosed(false),
    /** `hold` before the computer goes down, which no agent outlives. */
    holdForShutdown: holdUntilClosed(true),
    isShutdownHeld: () => shutdownHolds > 0,
    /** A hold kept this call from starting, so whatever ended it cut nothing. */
    neverStarted: (id: string) => neverStarted.has(id),
    /** Keeps `neverStarted` in this file for the next server, and reads what the last one left. */
    saveTo: (path: string) => {
      savePath = path;
      try {
        neverStarted = new Set(JSON.parse(NodeFS.readFileSync(path, "utf8")));
      } catch {}
    },
  };
};

/** Every Claude session of this server, for a restart that cuts off no tool call. */
export const ClaudeToolHold = Context.Reference<ReturnType<typeof make>>("t3/claudeToolHold", {
  defaultValue: make,
});
