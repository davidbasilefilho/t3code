import type { CommandId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type { PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import { isLaunchCompletion } from "./NotificationMailbox.ts";

/** Sends a steer its turn did not read as a message of its own. */
export function steerFollowUpCommand(
  commandId: CommandId,
  {
    run,
    message,
    steer,
    afterRunOrdinal,
  }: {
    readonly run: OrchestrationV2Run;
    readonly message: OrchestrationV2ConversationMessage;
    readonly steer:
      | Extract<PendingOrchestrationEffectV2["request"], { readonly type: "provider-turn.steer" }>
      | undefined;
    readonly afterRunOrdinal: number;
  },
) {
  return {
    type: "message.dispatch",
    commandId,
    threadId: run.threadId,
    messageId: message.id,
    steerFollowUpOfRunId: run.id,
    steerFollowUpAfterRunOrdinal: afterRunOrdinal,
    ...(message.followsThreadSelection === true || isLaunchCompletion(message)
      ? {}
      : { modelSelection: steer?.modelSelection ?? run.modelSelection }),
    text: message.text,
    ...(message.context ? { context: message.context } : {}),
    attachments: message.attachments,
    ...(message.delegatedCompletion === undefined
      ? {}
      : { delegatedCompletion: message.delegatedCompletion }),
    ...(message.notification === undefined ? {} : { notification: message.notification }),
    dispatchMode: { type: "queue_after_active" },
    createdBy: message.createdBy,
    creationSource: message.creationSource,
    ...(message.scheduledTaskId === undefined ? {} : { scheduledTaskId: message.scheduledTaskId }),
    ...(message.senderThreadId === undefined ? {} : { senderThreadId: message.senderThreadId }),
    ...(message.linkedSender === undefined ? {} : { linkedSender: message.linkedSender }),
  } as const;
}
