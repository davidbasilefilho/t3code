import type { HookCallback, Options as ClaudeQueryOptions } from "@anthropic-ai/claude-agent-sdk";
import * as Predicate from "effect/Predicate";

export const CLAUDE_CALL_MOVED_FOR_STEER =
  "T3 Code moved this call to the background by itself, because a message for you arrived while it ran. The user did not ask for the move. The call was not stopped; you get its result when it ends. Read the message now, and do not start the call again.";

// Claude Code words T3's own move as the user's.
export const makeExplainMoveHook =
  (movedForSteer: () => ReadonlyMap<string, unknown> | undefined): HookCallback =>
  async (hookInput, toolUseId) => {
    if (
      hookInput.hook_event_name !== "PostToolUse" ||
      toolUseId === undefined ||
      movedForSteer()?.has(toolUseId) !== true
    ) {
      return {};
    }
    const { tool_response: response } = hookInput;
    if (!Predicate.isObject(response)) return {};
    const { backgroundedByUser, ...output } = response as Record<string, unknown>;
    // The call can also end by itself while T3 asks for the move.
    if (backgroundedByUser !== true && output.status !== "async_launched") return {};
    return {
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: CLAUDE_CALL_MOVED_FOR_STEER,
        ...(backgroundedByUser === true ? { updatedToolOutput: output } : {}),
      },
    };
  };

// Last: a process kept through a restart calls hooks by their position in this list.
export const attachClearMoveNoticeHook = (
  queryOptions: ClaudeQueryOptions,
  movedForSteer: () => ReadonlyMap<string, unknown> | undefined,
): void => {
  queryOptions.hooks = {
    ...queryOptions.hooks,
    PostToolUse: [
      ...(queryOptions.hooks?.PostToolUse ?? []),
      { matcher: "Bash|PowerShell|Task|Agent", hooks: [makeExplainMoveHook(movedForSteer)] },
    ],
  };
};
