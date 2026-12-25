import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";

export class TurnPreparationService extends Context.Service<
  TurnPreparationService,
  {
    /**
     * Starts an idle thread's provider process before its message is sent. Does nothing where that
     * would not help, and never fails: the turn itself reports what stops it.
     */
    readonly prepare: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/TurnPreparationService") {}

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const runtimePolicy = yield* RuntimePolicy.RuntimePolicyV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;

  return TurnPreparationService.of({
    prepare: Effect.fn("TurnPreparationService.prepare")(
      function* (threadId) {
        const { thread, providerThreads, providerSessions } = yield* projections.getThreadRecords(
          threadId,
          ["providerThreads", "providerSessions"],
        );
        const { modelSelection } = thread;
        const providerThread = providerThreads.find(
          (candidate) => candidate.id === thread.activeProviderThreadId,
        );
        const nativeThreadId = providerThread?.nativeThreadRef?.nativeId;
        if (
          thread.deletedAt !== null ||
          thread.archivedAt !== null ||
          providerThread === undefined ||
          providerThread.providerSessionId === null ||
          providerThread.status === "error" ||
          // The turn that reports finished background work opens the session with it.
          (providerThread.pendingBackgroundTasks?.length ?? 0) > 0 ||
          providerThread.providerInstanceId !== modelSelection.instanceId ||
          nativeThreadId == null ||
          (yield* registry.get(modelSelection.instanceId)).preparesTurns !== true ||
          (yield* projections.getRunningTurnContext(threadId)).run !== undefined
        ) {
          return;
        }
        const policy = yield* runtimePolicy.resolve({ thread, modelSelection });
        const resumeFromSession = providerSessions.find(
          (candidate) => candidate.id === providerThread.providerSessionId,
        );
        const itemIdentityVersion = providerThread.nativeMetadata?.itemIdentityVersion;
        const session = yield* sessions.open({
          threadId,
          providerSessionId: providerThread.providerSessionId,
          modelSelection,
          runtimePolicy: policy,
          expectedDriver: providerThread.nativeThreadRef?.driver ?? providerThread.driver,
          initialTurnAllowsPromptSuggestions: true,
          initialNativeThreadId: nativeThreadId,
          ...(resumeFromSession === undefined ? {} : { resumeFromSession }),
          ...(itemIdentityVersion === undefined
            ? {}
            : { initialProviderItemIdentityVersion: itemIdentityVersion }),
        });
        yield* (
          session.prepareTurn?.({
            appThread: thread,
            threadId,
            providerThread,
            modelSelection,
            runtimePolicy: policy,
          }) ?? Effect.void
        );
      },
      Effect.scoped,
      (effect, threadId) =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.logDebug("Could not start the provider ahead of a turn", { threadId, cause }),
          ),
        ),
    ),
  });
});

export const layer = Layer.effect(TurnPreparationService, make);
