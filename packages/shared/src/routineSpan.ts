/** A successful span faster than this is sampled in the local trace file. Any span under 1 ms is. */
export const sampledBelowNanos = (routine: boolean) => (routine ? 10_000_000n : 1_000_000n);

/** Keep one in 256 even for fast, successful routine work. */
export const keepRoutineSample = (spanId: string) => spanId.endsWith("00");

export const ROUTINE_ATTRIBUTE = "t3.trace.routine";
/** Marks high-volume bookkeeping spans the local trace file may sample. SQLite spans count without it. */
export const routineSpan = { [ROUTINE_ATTRIBUTE]: true } as const;
