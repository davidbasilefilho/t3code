import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ProviderCapabilities } from "@t3tools/contracts/orchestrationV2";
import { isCleanStart } from "@t3tools/shared/cleanStart";

export interface ProviderSelectionTransitionInput {
  readonly current: ModelSelection;
  readonly target: ModelSelection;
  readonly sessionCapabilities: OrchestrationV2ProviderCapabilities;
}

export type ProviderSelectionTransitionPlan =
  | { readonly type: "apply_on_next_turn" }
  | { readonly type: "restart_session" }
  | { readonly type: "create_with_handoff" }
  | { readonly type: "reject"; readonly reason: string };

export function turnScopedSelectionTransition(): ProviderSelectionTransitionPlan {
  return { type: "apply_on_next_turn" };
}

/** For agents that read their configuration once: a changed clean start needs a new process. */
export function cleanStartSelectionTransition(
  input: Pick<ProviderSelectionTransitionInput, "current" | "target">,
): ProviderSelectionTransitionPlan {
  return isCleanStart(input.current) === isCleanStart(input.target)
    ? { type: "apply_on_next_turn" }
    : { type: "restart_session" };
}

export function acpSelectionTransition(
  input: ProviderSelectionTransitionInput,
): ProviderSelectionTransitionPlan {
  if (
    input.current.model !== input.target.model &&
    !input.sessionCapabilities.sessions.supportsModelSwitchInSession
  ) {
    return {
      type: "reject",
      reason: "The active ACP session does not expose a model-switch capability.",
    };
  }
  return { type: "apply_on_next_turn" };
}
