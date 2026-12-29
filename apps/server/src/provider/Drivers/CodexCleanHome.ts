import { linkCleanHome } from "@t3tools/provider-core/server/cleanHome";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { parse as parseToml, stringify as stringifyToml, type TomlTable } from "smol-toml";

// How Codex reaches its model and what the user trusts, not how the agent should behave.
const KEPT_CONFIG_KEYS = [
  "model_provider",
  "model_providers",
  "openai_base_url",
  "chatgpt_base_url",
  "forced_login_method",
  "forced_chatgpt_workspace_id",
  "sqlite_home",
  "projects",
  "windows",
];

export class CodexCleanHomeConfigError extends Schema.TaggedError<CodexCleanHomeConfigError>()(
  "CodexCleanHomeConfigError",
  { homePath: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not read config.toml in '${this.homePath}' for a clean start.`;
  }
}

export function cleanCodexConfig(
  configToml: string,
  personalSkillPaths: ReadonlyArray<string>,
): string {
  const config: TomlTable = parseToml(configToml);
  return stringifyToml({
    ...Object.fromEntries(
      KEPT_CONFIG_KEYS.flatMap((key) => (config[key] === undefined ? [] : [[key, config[key]]])),
    ),
    // The apps connected to the ChatGPT account.
    features: { apps: false },
    // Codex finds these from the home directory, whatever CODEX_HOME says.
    skills: { config: personalSkillPaths.map((path) => ({ path, enabled: false })) },
  });
}

/** A Codex home without the user's rules, skills, plugins, hooks or MCP servers. */
export const materializeCodexCleanHome = Effect.fn("materializeCodexCleanHome")(function* (input: {
  readonly homePath: string;
  readonly cleanHomePath: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* linkCleanHome({
    home: input.homePath,
    cleanHome: input.cleanHomePath,
    // Sessions stay shared, so a thread can change this choice and go on.
    directories: ["sessions", "archived_sessions", "thread-writer-locks"],
    files: ["auth.json"],
  });
  const skillsPath = path.join(yield* HostProcess.HomeDirectory, ".agents", "skills");
  const list = (directory: string, recursive: boolean) =>
    fileSystem
      .readDirectory(directory, { recursive })
      .pipe(Effect.orElseSucceed((): Array<string> => []));
  // Listed one by one, because a recursive read does not enter linked folders.
  const skills = yield* Effect.forEach(yield* list(skillsPath, false), (name) =>
    list(path.join(skillsPath, name), true).pipe(
      Effect.map((files) =>
        files
          .filter((file) => path.basename(file) === "SKILL.md")
          .map((file) => path.join(skillsPath, name, file)),
      ),
    ),
  );
  const configToml = yield* fileSystem
    .readFileString(path.join(input.homePath, "config.toml"))
    .pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(""),
      ),
    );
  yield* writeFileStringAtomically({
    filePath: path.join(input.cleanHomePath, "config.toml"),
    contents: yield* Effect.try({
      try: () => cleanCodexConfig(configToml, skills.flat()),
      catch: (cause) => new CodexCleanHomeConfigError({ homePath: input.homePath, cause }),
    }),
  });
});

export const resolveCodexCleanStartRuntime = Effect.fn("CodexCleanHome.resolveRuntime")(function* <
  S extends { readonly homePath?: string },
>(input: {
  readonly cleanStart: boolean;
  readonly instanceId: string;
  readonly stateDir: string;
  readonly settings: S;
  readonly environment: NodeJS.ProcessEnv;
}) {
  if (!input.cleanStart) {
    return { settings: input.settings, environment: input.environment };
  }
  const path = yield* Path.Path;
  const homePath = input.settings.homePath || path.join(yield* HostProcess.HomeDirectory, ".codex");
  const cleanHomePath = path.join(input.stateDir, "providers", "codex", input.instanceId, "clean");
  yield* materializeCodexCleanHome({ homePath, cleanHomePath });
  return {
    settings: { ...input.settings, homePath: cleanHomePath },
    environment: {
      ...input.environment,
      CODEX_SQLITE_HOME: input.environment.CODEX_SQLITE_HOME?.trim() || homePath,
    },
  };
});
