import { linkCleanHome } from "@t3tools/provider-core/server/cleanHome";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

const AGENT_DIR_ARGUMENT = "--agent-dir";
const PERSONAL_ARGUMENTS: ReadonlySet<string> = new Set([
  "--append-system-prompt",
  "--extension",
  "-e",
  "--prompt-template",
  "--skill",
  "--system-prompt",
]);

/** `resolvePiLaunchArgs` has already split `--flag=value` for the built-in arguments. */
export function piCleanLaunchArgs(args: ReadonlyArray<string>): {
  readonly args: ReadonlyArray<string>;
  readonly agentDir: string | undefined;
} {
  const kept: Array<string> = [];
  let agentDir: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === AGENT_DIR_ARGUMENT) {
      index += 1;
      agentDir = args[index];
    } else if (PERSONAL_ARGUMENTS.has(arg)) {
      index += 1;
    } else {
      kept.push(arg);
    }
  }
  return { args: kept, agentDir };
}

/** Starts Pi on a folder of its own that shares only the sign-in, models, trust and sessions. */
export const piCleanStart = Effect.fn("piCleanStart")(function* (input: {
  readonly cleanDir: string;
  readonly cwd: string;
  readonly launchArgs: ReadonlyArray<string>;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const path = yield* Path.Path;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const { args, agentDir } = piCleanLaunchArgs(input.launchArgs);
  const configured = agentDir?.trim() || input.environment.PI_CODING_AGENT_DIR?.trim();
  const home = configured
    ? path.resolve(input.cwd, expandHomePath(configured, homeDirectory))
    : path.join(homeDirectory, ".pi", "agent");
  yield* linkCleanHome({
    home,
    cleanHome: input.cleanDir,
    directories: ["sessions"],
    files: ["auth.json", "models.json", "models-store.json", "trust.json"],
  });
  yield* writeFileStringAtomically({
    filePath: path.join(input.cleanDir, "settings.json"),
    // Pi also reads ~/.agents/skills, whatever its folder is. This leaves the project's skills on.
    contents: '{"skills":["!**"]}\n',
  });
  return {
    launchArgs: args,
    environment: { ...input.environment, PI_CODING_AGENT_DIR: input.cleanDir },
  };
});
