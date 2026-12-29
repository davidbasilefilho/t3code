import type { ServerProviderModel } from "@t3tools/contracts/server";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";

import { createModelCapabilities, getModelSelectionBooleanOptionValue } from "./model.ts";

/** Starts the agent without the configuration the user keeps for it outside T3 Code. */
export const CLEAN_START_OPTION_ID = "cleanStart";

export const isCleanStart = (selection: ModelSelection): boolean =>
  getModelSelectionBooleanOptionValue(selection, CLEAN_START_OPTION_ID) === true;

export const withCleanStartOption = (model: ServerProviderModel): ServerProviderModel => {
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  if (descriptors.some((descriptor) => descriptor.id === CLEAN_START_OPTION_ID)) return model;
  return {
    ...model,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        ...descriptors,
        {
          id: CLEAN_START_OPTION_ID,
          label: "Clean start",
          description:
            "Runs without the user's global rules, skills, plugins, hooks and MCP servers. For work they must not influence.",
          type: "boolean",
        },
      ],
    }),
  };
};
