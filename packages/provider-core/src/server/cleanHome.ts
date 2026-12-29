import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/**
 * A configuration folder of its own for an agent that must start clean. Only the named entries of
 * the user's folder are reachable from it, as links, so a renewed sign-in lands in the real file.
 */
export const linkCleanHome = Effect.fn("linkCleanHome")(function* (input: {
  readonly home: string;
  readonly cleanHome: string;
  readonly directories: ReadonlyArray<string>;
  readonly files: ReadonlyArray<string>;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.makeDirectory(input.cleanHome, { recursive: true, mode: 0o700 });
  yield* Effect.forEach(
    input.directories,
    (name) => fileSystem.makeDirectory(path.join(input.home, name), { recursive: true }),
    { discard: true },
  );
  yield* Effect.forEach(
    [...input.directories, ...input.files],
    Effect.fnUntraced(function* (name) {
      const target = path.join(input.home, name);
      const link = path.join(input.cleanHome, name);
      const linked = fileSystem.readLink(link).pipe(
        Effect.map((current) => current === target),
        Effect.orElseSucceed(() => false),
      );
      if (yield* linked) return;
      // Not recursive: a real folder here holds something, so it fails instead of being emptied.
      yield* fileSystem.remove(link).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.void,
        ),
      );
      // Another session may have linked it in between.
      yield* fileSystem
        .symlink(target, link)
        .pipe(
          Effect.catch((error) =>
            Effect.flatMap(linked, (done) => (done ? Effect.void : Effect.fail(error))),
          ),
        );
    }),
    { discard: true },
  );
});
