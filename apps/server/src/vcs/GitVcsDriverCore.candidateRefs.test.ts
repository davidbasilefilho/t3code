import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import { makeGitVcsDriverCore } from "./GitVcsDriverCore.ts";

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-git-vcs-driver-candidate-refs-test-",
});
const layerTest = GitVcsDriver.layer.pipe(
  Layer.provideMerge(layerServerConfig),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const makeTmpDir = (prefix = "git-vcs-driver-candidate-refs-") =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.makeTempDirectoryScoped({ prefix });
  });

const writeTextFile = (cwd: string, relativePath: string, content: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const fullPath = path.join(cwd, relativePath);
    yield* fileSystem.makeDirectory(path.dirname(fullPath), { recursive: true });
    yield* fileSystem.writeFileString(fullPath, content);
  });

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({
      operation: "GitVcsDriver.test.git",
      cwd,
      args,
      timeoutMs: 10_000,
    });
    return result.stdout.trim();
  });

const gitWithStdin = (cwd: string, args: ReadonlyArray<string>, stdin: string) =>
  Effect.flatMap(GitVcsDriver.GitVcsDriver, (driver) =>
    driver.execute({ operation: "GitVcsDriver.test.git", cwd, args, stdin, timeoutMs: 10_000 }),
  ).pipe(Effect.map((result) => result.stdout.trim()));

const initRepoWithCommit = (cwd: string) =>
  Effect.gen(function* () {
    yield* git(cwd, ["init"]);
    yield* git(cwd, ["config", "user.name", "Test"]);
    yield* git(cwd, ["config", "user.email", "test@example.com"]);
    yield* writeTextFile(cwd, "README.md", "hello\n");
    yield* git(cwd, ["add", "."]);
    yield* git(cwd, ["commit", "-m", "initial"]);
  });

// origin/HEAD names origin/main, and topic branches fill nested loose ref directories.
const makeBaseBranchRepository = Effect.gen(function* () {
  const cwd = yield* makeTmpDir();
  const remote = yield* makeTmpDir("git-vcs-driver-remote-");
  yield* initRepoWithCommit(cwd);
  yield* git(cwd, ["branch", "-M", "main"]);
  yield* git(remote, ["init", "--bare"]);
  yield* git(cwd, ["remote", "add", "origin", remote]);
  yield* git(cwd, ["push", "origin", "main"]);
  yield* git(cwd, ["remote", "set-head", "origin", "main"]);
  const head = yield* git(cwd, ["rev-parse", "HEAD"]);
  yield* gitWithStdin(
    cwd,
    ["update-ref", "--stdin"],
    Array.from({ length: 40 }, (_, i) => `create refs/heads/topic-${i % 8}/t${i} ${head}\n`).join(
      "",
    ),
  );
  yield* git(cwd, ["checkout", "-b", "feature/x"]);
  yield* writeTextFile(cwd, "feature.txt", "feature\n");
  yield* git(cwd, ["add", "."]);
  yield* git(cwd, ["commit", "-m", "feature"]);
  return cwd;
});

it.effect("checks a cached base against its candidate refs, not every loose ref", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegateFileSystem = yield* FileSystem.FileSystem;
      const delegateSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      let refDirectoryReads = 0;
      let configLists = 0;
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(
          FileSystem.FileSystem,
          FileSystem.FileSystem.of({
            ...delegateFileSystem,
            readDirectoryEntries: (directory) => {
              if (directory.split(path.sep).includes("refs")) refDirectoryReads++;
              return delegateFileSystem.readDirectoryEntries(directory);
            },
          }),
        ),
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            if (
              ChildProcess.isStandardCommand(command) &&
              command.args.join(" ") === "config --list -z"
            )
              configLists++;
            return delegateSpawner.spawn(command);
          }),
        ),
      );
      const cwd = yield* makeBaseBranchRepository;
      const baseRef = Effect.map(
        driver.statusDetailsLocal(cwd, { includeBranchChanges: true }),
        (status) => status.branchChanges?.baseRef,
      );
      assert.equal(yield* baseRef, "origin/main");

      refDirectoryReads = 0;
      configLists = 0;
      assert.equal(yield* baseRef, "origin/main");
      const warmConfigLists = configLists;
      assert.equal(refDirectoryReads, 0, "loose ref directories read on a warm base hit");

      // A stale entry is refilled with the stamp that found it stale, so it reads config no more
      // often than a warm hit.
      yield* git(cwd, ["config", "t3.unrelated", "changed"]);
      configLists = 0;
      assert.equal(yield* baseRef, "origin/main");
      assert.equal(configLists, warmConfigLists, "extra config reads to refill a stale base");

      yield* git(cwd, ["config", "branch.feature/x.t3-merge-base-ref", "refs/remotes/origin/main"]);
      yield* baseRef;
      refDirectoryReads = 0;
      assert.equal(yield* baseRef, "origin/main");
      assert.equal(refDirectoryReads, 0, "loose ref directories read on a warm recorded base hit");
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect("picks the same base after each change to its candidate refs", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const cwd = yield* makeBaseBranchRepository;
      const base = Effect.map(
        driver.statusDetailsLocal(cwd, { includeBranchChanges: true }),
        (status) => [status.branchChanges?.baseRef, status.branchChanges?.insertions],
      );
      const includeDir = yield* makeTmpDir();
      const included = `${includeDir}/included.gitconfig`;
      yield* git(cwd, ["config", "include.path", included]);
      const record = "branch.feature/x.t3-merge-base-ref";
      // Git argument lists to run, then the base and its insertions; a moved tip keeps the base.
      const steps: ReadonlyArray<readonly [ReadonlyArray<ReadonlyArray<string>>, string, number]> =
        [
          [[], "origin/main", 1],
          [
            [
              ["push", "origin", "feature/x:main"],
              ["fetch", "origin"],
            ],
            "origin/main",
            0,
          ],
          [[["config", record, "refs/remotes/origin/main"]], "origin/main", 0],
          [[["branch", "origin/main", "main"]], "refs/remotes/origin/main", 0],
          [[["branch", "-D", "origin/main"]], "origin/main", 0],
          [[["config", "--unset", record]], "origin/main", 0],
          [[["config", "--file", included, record, "refs/heads/main"]], "refs/heads/main", 1],
          [[["config", "--file", included, "--unset", record]], "origin/main", 0],
          [
            [
              ["push", "origin", "main:master"],
              ["fetch", "origin"],
              ["remote", "set-head", "origin", "master"],
            ],
            "origin/master",
            1,
          ],
          // A branch named like origin/HEAD makes Git's lookup of it ambiguous.
          [[["branch", "refs/remotes/origin/HEAD"]], "origin/main", 0],
          [[["branch", "-D", "refs/remotes/origin/HEAD"]], "origin/master", 1],
          // A tag named like origin/HEAD also makes it ambiguous, and T3 does not watch tags, so
          // each tag change rides along with a default-branch change that must still be seen.
          [
            [
              ["tag", "refs/remotes/origin/HEAD"],
              ["update-ref", "-d", "refs/remotes/origin/main"],
            ],
            "main",
            1,
          ],
          [[["update-ref", "refs/remotes/origin/main", "feature/x"]], "origin/main", 0],
          // A dangling origin/HEAD falls back to the default names.
          [
            [
              ["tag", "-d", "refs/remotes/origin/HEAD"],
              ["update-ref", "-d", "refs/remotes/origin/master"],
            ],
            "origin/main",
            0,
          ],
          [
            [
              ["remote", "set-head", "origin", "main"],
              ["pack-refs", "--all"],
            ],
            "origin/main",
            0,
          ],
          [[["update-ref", "-d", "refs/remotes/origin/main"]], "main", 1],
        ];
      for (const [commands, expectedRef, expectedInsertions] of steps) {
        for (const args of commands) {
          yield* git(cwd, [...args]);
        }
        const expected = [expectedRef, expectedInsertions];
        const concurrent = yield* Effect.all([base, base], { concurrency: 2 });
        assert.deepStrictEqual([...concurrent, yield* base], [expected, expected, expected]);
      }
    }),
  ).pipe(Effect.provide(layerTest)),
);
