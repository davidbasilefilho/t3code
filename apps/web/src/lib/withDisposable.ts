/**
 * Runs `run` and then disposes `held`. A component calls this instead of `using`, which makes
 * React Compiler skip the whole component without reporting it.
 */
export async function withDisposable<Held extends Disposable, Result>(
  held: Held,
  run: (held: Held) => Promise<Result>,
): Promise<Result> {
  using current = held;
  return await run(current);
}
