// oxlint-disable effecttsgo/node-builtin-import -- the Claude SDK's spawn hook takes a synchronous ChildProcess-shaped object.
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import { signalProcessGroup } from "@t3tools/provider-core/server/processGroup";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { ClaudeToolHold } from "../orchestration-v2/Adapters/claudeToolHold.ts";

/** `0` ends every agent with the server. */
const AGENT_HOLDER_ENV = "T3CODE_KEEP_AGENTS";
/** How long an agent works on without a server. */
const GRACE_SECONDS = 120;
/** The journal is in memory. An agent whose turn prints more ends with the server. */
const MAX_JOURNAL_BYTES = 64 * 1024 * 1024;
/** Settled output is dropped from the journal each time it has grown by this much. */
const COMPACT_JOURNAL_BYTES = 8 * 1024 * 1024;
/** After the agent, for what it wrote last. A job that left its group can keep a pipe open. */
const DRAIN_MS = 1_000;
const EXIT_MARK = "!exit ";
const GO = new TextEncoder().encode("go\n");

// Keeps an agent's named pipes open itself, so the agent never sees one close between two servers.
// Its watcher reads `server`, which a server holds open: `end` closes the agent's stdin, and the
// group ends after `grace` seconds without a server, or once `server` is gone. TERM is trapped, because an agent would inherit
// an ignored one. The first line gates the agent until the server has recorded it.
const HOLDER = `read -r _ || exit 1
d=$1 grace=$2
cd -P -- "$3" || exit 125
shift 3
PATH=/usr/bin:/bin\${PATH:+:$PATH} mkfifo -m 600 "$d/in" "$d/out" "$d/err" "$d/server" || exit 125
exec 3<>"$d/in" 4<>"$d/out" 5<>"$d/err"
trap : TERM
{
  trap - TERM
  PATH=/usr/bin:/bin\${PATH:+:$PATH}
  while :; do
    { trap '' TERM; sleep "$grace"; rm -rf -- "$d"; kill -TERM 0; sleep 5; kill -KILL 0; } 3<&- &
    timer=$!
    {
      kill -KILL "$timer"
      while read -r line; do [ "$line" != end ] || exec 3<&-; done
    } <"$d/server" || kill -KILL 0
  done
} </dev/null >/dev/null 2>&1 4<&- 5<&- &
watcher=$!
exec <"$d/in" 3<&-
echo ready
exec >&4 2>&5
"$@" 4<&- 5<&-
printf '\\n${EXIT_MARK}%s\\n' "$?"
while kill -0 "$watcher" 2>/dev/null; do wait "$watcher"; done
`;

const Identity = Schema.Struct({ pid: Schema.Int, startTime: Schema.String });
const HeldAgent = Schema.Struct({
  ...Identity.fields,
  threadId: Schema.String,
  /** Holds the agent's pipes, this record, and what the next server needs of its output. */
  directory: Schema.String,
  unit: Schema.optionalKey(Schema.String),
  /** The server that reads the agent's output. */
  owner: Identity,
});
export type HeldAgent = typeof HeldAgent.Type;
const decodeHeldAgent = Schema.decodeUnknownSync(Schema.fromJsonString(HeldAgent));
const decodeType = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ type: Schema.String })),
);
const decodeRoster = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ tasks: Schema.Array(Schema.Unknown) })),
);

const JournalBlock = Schema.Struct({
  type: Schema.String,
  id: Schema.optionalKey(Schema.String),
  tool_use_id: Schema.optionalKey(Schema.String),
});
const JournalLine = Schema.Struct({
  type: Schema.String,
  subtype: Schema.optionalKey(Schema.String),
  event: Schema.optionalKey(Schema.Struct({ type: Schema.String })),
  parent_tool_use_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  task_id: Schema.optionalKey(Schema.String),
  tool_use_id: Schema.optionalKey(Schema.String),
  tasks: Schema.optionalKey(Schema.Array(Schema.Struct({ task_id: Schema.String }))),
  message: Schema.optionalKey(
    Schema.Struct({
      content: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(JournalBlock)])),
    }),
  ),
});
const decodeJournalLine = Schema.decodeUnknownOption(Schema.fromJsonString(JournalLine));

/**
 * What the next server still needs of a journal. The model's latest message starts only once every
 * tool call before it has its result, so of what came earlier only background work is unsettled.
 * Reading the rest again would move finished work to the end of the thread.
 */
export const unsettledOutput = (journal: Buffer): Buffer => {
  const lines: Array<{ readonly start: number; readonly end: number }> = [];
  for (let start = 0, end; (end = journal.indexOf(10, start) + 1) > 0; start = end)
    lines.push({ start, end });
  const text = ({ start, end }: (typeof lines)[number]) => journal.toString("utf8", start, end);
  const head = ({ start, end }: (typeof lines)[number]) =>
    journal.toString("latin1", start, Math.min(end, start + 200));
  const latest = lines.findLastIndex(
    (line) =>
      head(line).includes('"message_start"') &&
      Option.exists(
        decodeJournalLine(text(line)),
        ({ event, parent_tool_use_id: parent }) => event?.type === "message_start" && !parent,
      ),
  );
  if (latest <= 0) return journal;

  const running = new Set<string>();
  const taskCalls = new Map<string, string>();
  let init: number | undefined;
  let roster: number | undefined;
  const earlier = lines.slice(0, latest).map((line, index) => {
    const start = head(line);
    // The agent's own text deltas are most of the journal.
    if (start.startsWith('{"type":"stream_event"') && text(line).includes('_tool_use_id":null'))
      return undefined;
    const frame = Option.getOrUndefined(decodeJournalLine(text(line)));
    if (frame?.subtype === "init") init = index;
    if (frame?.subtype === "background_tasks_changed") {
      roster = index;
      running.clear();
      for (const task of frame.tasks ?? []) running.add(task.task_id);
    }
    if (frame?.subtype === "task_started" && frame.task_id !== undefined)
      taskCalls.set(frame.task_id, frame.tool_use_id ?? "");
    return frame;
  });
  const calls = new Set([...running].flatMap((task) => taskCalls.get(task) || []));
  const kept = earlier.map((frame, index) => {
    if (frame === undefined) return false;
    const { task_id: task, parent_tool_use_id: parent, message, type } = frame;
    const content = Array.isArray(message?.content) ? message.content : [];
    const own =
      (parent != null && calls.has(parent)) ||
      content.some(({ id, tool_use_id: call }) => calls.has(id ?? call ?? ""));
    // A nested agent's frames name the call its parent made.
    if (own) for (const { id } of content) if (id !== undefined) calls.add(id);
    return (
      own ||
      index === init ||
      index === roster ||
      type === "control_request" ||
      (task !== undefined && running.has(task))
    );
  });
  const from = lines[latest]?.start ?? 0;
  return Buffer.concat([
    ...lines
      .slice(0, latest)
      .flatMap(({ start, end }, index) => (kept[index] ? [journal.subarray(start, end)] : [])),
    journal.subarray(from),
  ]);
};

const RECORD = "agent.json";
const JOURNAL = "journal";

const readStartTime = (pid: number) => {
  try {
    const stat = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
    // The command's name can hold spaces and parentheses.
    const [state, ...fields] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return state === "Z" ? undefined : fields[18];
  } catch {
    return undefined;
  }
};
const isAlive = ({ pid, startTime }: typeof Identity.Type) => readStartTime(pid) === startTime;

const readRecord = (directory: string) => {
  try {
    return decodeHeldAgent(NodeFS.readFileSync(NodePath.join(directory, RECORD), "utf8"));
  } catch {
    return undefined;
  }
};

const signalNames = new Map(
  Object.entries(NodeOS.constants.signals).map(([name, number]) => [
    number,
    name as NodeJS.Signals,
  ]),
);

/** The agent as the Claude SDK sees it: a ChildProcess whose pipes outlive this server. */
export class HeldProcess extends NodeEvents.EventEmitter {
  pid: number | undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  /** The server is stopping and leaves the agent to the next one. */
  detached = false;
  readonly stdout = new NodeStream.PassThrough();
  readonly stderr = new NodeStream.PassThrough();
  readonly stdin: NodeStream.Writable;
  private directory: string | undefined;
  private input: NodeNet.Socket | undefined;
  private output: NodeNet.Socket | undefined;
  private errors: NodeNet.Socket | undefined;
  private presence: number | undefined;
  private journal: number | undefined;
  private journalBytes = 0;
  private compactAt = COMPACT_JOURNAL_BYTES;
  /** What the SDK wrote before the pipes existed. */
  private waiting: Array<Uint8Array> = [];
  private stdinEnded = false;
  private pendingSignal: NodeJS.Signals | undefined;
  private partialLine: Uint8Array[] = [];
  private turnOpen = false;
  private backgroundTasks = 0;
  private exit: readonly [number | null, NodeJS.Signals | null] | undefined;

  constructor() {
    super();
    this.stdin = new NodeStream.Writable({
      write: (chunk: Buffer, _encoding, done) => {
        if (chunk.subarray(0, 40).includes('"type":"user"')) this.beginTurn();
        if (this.input !== undefined) this.input.write(chunk);
        else if (!this.detached) this.waiting.push(chunk);
        done();
      },
      final: (done) => {
        this.stdinEnded = true;
        this.closeInput();
        done();
      },
    });
  }

  /** A turn or background work that ending the agent would cut off. */
  get busy() {
    return this.turnOpen || this.backgroundTasks > 0;
  }

  /** Whether the next server can go on from here. */
  get holdable() {
    return (
      this.journal !== undefined &&
      this.exit === undefined &&
      !this.killed &&
      !this.stdinEnded &&
      this.input?.writableLength === 0
    );
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    if (this.exitCode !== null || this.signalCode !== null) return false;
    // A stopping server closes its queries. The agent it leaves behind must not hear that.
    if (this.detached) this.leave();
    else {
      this.killed = true;
      if (this.pid === undefined) this.pendingSignal = signal;
      else this.signal(signal);
    }
    return true;
  }

  detach() {
    this.detached = true;
    this.close();
  }

  /** The agent runs, but nothing of it can be read yet. */
  started(pid: number) {
    this.pid = pid;
    this.emit("spawn");
    if (this.pendingSignal !== undefined) this.signal(this.pendingSignal);
  }

  failed(error: unknown) {
    if (this.pid === undefined) this.emit("error", error);
    else this.finish([null, "SIGKILL"]);
  }

  /** It ended before its pipes existed, such as when systemd refused its scope. */
  endedEarly(code: number, stderr: string) {
    this.stderr.write(stderr);
    this.finish([code, null]);
  }

  open(directory: string) {
    if (this.exit !== undefined) return;
    this.directory = directory;
    const { O_RDONLY, O_RDWR, O_NONBLOCK } = NodeFS.constants;
    // Read and write opens a pipe without waiting for the other side.
    const pipe = (name: string, flags: number) =>
      NodeFS.openSync(NodePath.join(directory, name), flags | O_NONBLOCK);
    this.presence = pipe("server", O_RDWR);
    const journalPath = NodePath.join(directory, JOURNAL);
    const earlier = NodeFS.existsSync(journalPath) ? NodeFS.readFileSync(journalPath) : undefined;
    this.journal = NodeFS.openSync(journalPath, "a", 0o600);
    if (earlier !== undefined) {
      this.journalBytes = earlier.length;
      this.readLines(unsettledOutput(earlier), true);
    }
    this.output = new NodeNet.Socket({ fd: pipe("out", O_RDONLY), writable: false });
    this.output.on("error", () => {});
    this.output.on("data", (chunk) => {
      // First, so a server that dies here loses nothing.
      this.record(chunk);
      this.readLines(chunk, false);
    });
    this.output.once("close", () => this.finish([null, "SIGKILL"]));
    this.errors = new NodeNet.Socket({ fd: pipe("err", O_RDONLY), writable: false });
    this.errors.on("error", () => {});
    this.errors.on("data", (chunk) => this.stderr.write(chunk));
    this.input = new NodeNet.Socket({ fd: pipe("in", O_RDWR), readable: false, writable: true });
    this.input.on("error", () => {});
    for (const chunk of this.waiting.splice(0)) this.input.write(chunk);
    if (this.stdinEnded) this.closeInput();
  }

  private signal(signal: NodeJS.Signals) {
    try {
      signalProcessGroup(this.pid ?? 0, signal);
    } catch {}
  }

  private closeInput() {
    if (this.detached) return this.leave();
    const { input, presence } = this;
    if (input === undefined || presence === undefined) return;
    input.write("", () => {
      input.destroy();
      // The holder closes its side too, so the agent reads the end.
      if (this.presence === presence) NodeFS.writeSync(presence, "end\n");
    });
  }

  private leave() {
    process.nextTick(() => this.report([0, null]));
  }

  private compact(directory: string) {
    const path = NodePath.join(directory, JOURNAL);
    const unsettled = unsettledOutput(NodeFS.readFileSync(path));
    // A new file, so a server that dies here leaves a whole journal.
    const compacted = NodeFS.openSync(`${path}.new`, "w", 0o600);
    try {
      NodeFS.writeFileSync(compacted, unsettled);
      NodeFS.renameSync(`${path}.new`, path);
    } finally {
      NodeFS.closeSync(compacted);
    }
    const previous = this.journal;
    this.journal = NodeFS.openSync(path, "a", 0o600);
    if (previous !== undefined) NodeFS.closeSync(previous);
    this.journalBytes = unsettled.length;
    this.compactAt = unsettled.length + COMPACT_JOURNAL_BYTES;
  }

  private record(chunk: Uint8Array) {
    if (this.journal === undefined) return;
    try {
      if (this.journalBytes > this.compactAt && this.directory !== undefined)
        this.compact(this.directory);
      this.journalBytes += chunk.length;
      if (this.journalBytes > MAX_JOURNAL_BYTES) throw new Error("The journal is full");
      NodeFS.writeSync(this.journal, chunk);
    } catch {
      // Without all of the turn the next server cannot continue it.
      NodeFS.ftruncateSync(this.journal);
      NodeFS.closeSync(this.journal);
      this.journal = undefined;
    }
  }

  /** What was printed before a new turn is settled: the next server does not need it. */
  private beginTurn() {
    if (!this.busy && this.journal !== undefined) {
      NodeFS.ftruncateSync(this.journal);
      this.journalBytes = 0;
      this.compactAt = COMPACT_JOURNAL_BYTES;
      for (const part of this.partialLine) this.record(part);
    }
    this.turnOpen = true;
  }

  private readLines(chunk: Buffer, replayed: boolean) {
    let from = 0;
    for (let at; (at = chunk.indexOf(10, from)) !== -1; from = at + 1) {
      const line = chunk.subarray(from, at + 1);
      this.receive(
        this.partialLine.length === 0 ? line : Buffer.concat([...this.partialLine, line]),
        replayed,
      );
      this.partialLine = [];
    }
    if (from < chunk.length) this.partialLine.push(chunk.subarray(from));
  }

  private receive(line: Buffer, replayed: boolean) {
    const head = line.subarray(0, 80).toString("latin1");
    if (head.startsWith(EXIT_MARK)) {
      const code = Number(head.slice(EXIT_MARK.length));
      const signal = code > 128 ? signalNames.get(code - 128) : undefined;
      return this.finish(signal === undefined ? [code, null] : [null, signal]);
    }
    // The answer to this server's `initialize` lists the questions still open, so a replayed one
    // is answered already. It does not list hooks, and answering a hook twice changes nothing.
    if (
      replayed &&
      head.startsWith('{"type":"control_') &&
      !line.includes('"subtype":"hook_callback"')
    )
      return;
    if (head.includes('"subtype":"background_tasks_changed"'))
      this.backgroundTasks = Option.match(decodeRoster(line.toString()), {
        onNone: () => this.backgroundTasks,
        onSome: ({ tasks }) => tasks.length,
      });
    else if (head.includes('"subtype":"init"')) this.turnOpen = true;
    // A result's keys come in no fixed order, unlike the other frames.
    else if (
      line.length > 1 &&
      !head.startsWith('{"type":') &&
      Option.exists(decodeType(line.toString()), ({ type }) => type === "result")
    )
      this.turnOpen = false;
    this.stdout.write(line);
  }

  private finish(exit: readonly [number | null, NodeJS.Signals | null]) {
    if (this.exit !== undefined || this.detached) return;
    this.exit = exit;
    this.signal("SIGKILL");
    const report = () => {
      clearTimeout(timer);
      this.report(exit);
      this.close();
      if (this.directory !== undefined)
        NodeFS.rmSync(this.directory, { recursive: true, force: true });
    };
    // oxlint-disable-next-line effecttsgo/global-timers -- a socket callback, outside any fiber.
    const timer = setTimeout(report, DRAIN_MS);
    if (this.errors === undefined || this.errors.closed) report();
    else this.errors.once("close", report);
  }

  private report([code, signal]: readonly [number | null, NodeJS.Signals | null]) {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.exitCode = code;
    this.signalCode = signal;
    this.stdout.end();
    this.stderr.end();
    this.emit("exit", code, signal);
  }

  private close() {
    this.output?.destroy();
    this.errors?.destroy();
    this.input?.destroy();
    for (const fd of [this.presence, this.journal]) if (fd !== undefined) NodeFS.closeSync(fd);
    this.presence = undefined;
    this.journal = undefined;
  }
}

export interface AgentHoldersShape {
  /** Agents a previous server left running, which this one has not taken over yet. */
  readonly inherited: ReadonlyMap<string, HeldAgent>;
  /** Threads whose agent survives this server's stop, or survived the previous one's. */
  readonly heldThreads: () => ReadonlySet<string>;
  readonly isHeld: (threadId: string) => boolean;
  /** Wraps the agent's command; `cwd` is entered by the shell, never by the server. */
  readonly hold: (
    command: string,
    cwd: string,
  ) => {
    readonly directory: string;
    readonly command: string;
    readonly args: ReadonlyArray<string>;
  };
  readonly launch: (input: {
    readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
    readonly directory: string;
    readonly threadId: string;
    readonly unit: string | undefined;
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly env: NodeJS.ProcessEnv;
    readonly register: ((pid: number) => () => void) | undefined;
  }) => HeldProcess;
  readonly attach: (agent: HeldAgent) => HeldProcess;
  /** The scopes of the agents `detach` left running. */
  readonly leftUnits: ReadonlySet<string>;
  /** Ends once `detach` has left the thread's agent running. */
  readonly left: (threadId: string) => Effect.Effect<void>;
  /** Leaves every working agent to the next server. An idle one ends with its session as usual. */
  readonly detach: Effect.Effect<void>;
}

export const AgentHolders = Context.Reference<AgentHoldersShape | undefined>(
  "t3/process/agentHolder/AgentHolders",
  { defaultValue: () => undefined },
);

const make = Effect.gen(function* () {
  const environment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const runtimeDirectory = environment.XDG_RUNTIME_DIR;
  const startTime = readStartTime(process.pid);
  if (
    platform !== "linux" ||
    !runtimeDirectory ||
    startTime === undefined ||
    environment[AGENT_HOLDER_ENV] === "0"
  )
    return undefined;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const toolHold = yield* ClaudeToolHold;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const now = yield* Clock.currentTimeMillis;
  const owner = { pid: process.pid, startTime };
  const root = NodePath.join(
    runtimeDirectory,
    `t3code-agents-${NodeCrypto.createHash("sha256").update(stateDir).digest("hex").slice(0, 12)}`,
  );
  NodeFS.mkdirSync(root, { recursive: true, mode: 0o700 });
  // A file, because systemd-run expands `${...}` in the arguments it is given.
  const holder = NodePath.join(root, "holder.sh");
  // A running shell reads its script as it goes, so an update replaces the file instead of its text.
  NodeFS.writeFileSync(`${holder}.new`, HOLDER);
  NodeFS.renameSync(`${holder}.new`, holder);

  const writeRecord = (agent: HeldAgent) => {
    const record = NodePath.join(agent.directory, RECORD);
    NodeFS.writeFileSync(`${record}.new`, JSON.stringify(agent), { mode: 0o600 });
    NodeFS.renameSync(`${record}.new`, record);
  };
  const inherited = new Map<string, HeldAgent>();
  for (const entry of NodeFS.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = NodePath.join(root, entry.name);
    const agent = readRecord(directory);
    // A launch another server has not recorded yet looks the same as one it never will.
    if (agent === undefined && now - NodeFS.statSync(directory).mtimeMs < GRACE_SECONDS * 1_000)
      continue;
    if (agent !== undefined && agent.owner.pid !== process.pid && isAlive(agent.owner)) continue;
    if (agent !== undefined && isAlive(agent)) {
      inherited.set(agent.threadId, agent);
      continue;
    }
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }

  const leftUnits = new Set<string>();
  const leaving = yield* Deferred.make<void>();
  const live = new Map<HeldProcess, Pick<HeldAgent, "threadId" | "unit">>();
  const own = (child: HeldProcess, agent: Pick<HeldAgent, "threadId" | "unit">) => {
    live.set(child, agent);
    // Closing its session reports the exit of an agent that was left running too.
    child.once("exit", () => {
      if (!child.detached) live.delete(child);
    });
  };
  const heldThreads = () =>
    new Set([
      ...inherited.keys(),
      ...[...live].flatMap(([child, { threadId }]) =>
        child.busy && (child.detached || (child.holdable && !toolHold.isShutdownHeld()))
          ? [threadId]
          : [],
      ),
    ]);
  return {
    inherited,
    leftUnits,
    left: (threadId) =>
      Deferred.await(leaving).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            const left = [...live].some(
              ([child, agent]) => child.detached && agent.threadId === threadId,
            );
            return left ? Effect.void : Effect.never;
          }),
        ),
      ),
    heldThreads,
    isHeld: (threadId) => heldThreads().has(threadId),
    hold: (command, cwd) => {
      const directory = NodePath.join(root, NodeCrypto.randomUUID());
      return {
        directory,
        command: "/bin/sh",
        args: [
          holder,
          directory,
          String(GRACE_SECONDS),
          // Relative to the server's cwd, as a native cwd is; the `./` keeps CDPATH out of it.
          cwd.startsWith("/") ? cwd : `./${cwd}`,
          command,
        ],
      };
    },
    launch: ({ spawner, directory, threadId, unit, command, args, env, register }) => {
      const child = new HeldProcess();
      own(child, { threadId, ...(unit === undefined ? {} : { unit }) });
      const recorded = Effect.fnUntraced(function* (pid: number) {
        const forget = register?.(pid);
        const agentStartTime = readStartTime(pid);
        if (agentStartTime === undefined) return yield* Effect.die(new Error("The agent ended"));
        writeRecord({
          pid,
          startTime: agentStartTime,
          threadId,
          directory,
          owner,
          ...(unit === undefined ? {} : { unit }),
        });
        child.once("exit", () => {
          if (!child.detached) forget?.();
        });
        child.started(pid);
      });
      Effect.gen(function* () {
        NodeFS.mkdirSync(directory, { mode: 0o700 });
        const gate = yield* Deferred.make<void>();
        const handle = yield* spawner.spawn(
          ChildProcess.make(command, args, {
            env,
            extendEnv: false,
            detached: true,
            // The agent waits for this line, so it never runs unrecorded.
            stdin: Stream.fromEffect(Effect.as(Deferred.await(gate), GO)),
          }),
        );
        // It may outlive this server, which must not wait for it either.
        yield* Effect.asVoid(handle.unref);
        yield* recorded(handle.pid).pipe(
          Effect.onError(() => Effect.sync(() => signalProcessGroup(handle.pid, "SIGKILL"))),
        );
        yield* Deferred.succeed(gate, undefined);
        const [ready, stderr] = yield* Effect.all(
          [
            Stream.mkString(Stream.decodeText(handle.stdout)),
            Stream.mkString(Stream.decodeText(handle.stderr)),
          ],
          { concurrency: 2 },
        );
        if (ready.includes("ready")) return child.open(directory);
        child.endedEarly(yield* handle.exitCode, stderr);
      }).pipe(
        Effect.scoped,
        Effect.catchCause((cause) => Effect.sync(() => child.failed(Cause.squash(cause)))),
        runFork,
      );
      return child;
    },
    attach: (agent) => {
      inherited.delete(agent.threadId);
      const child = new HeldProcess();
      child.pid = agent.pid;
      own(child, agent);
      writeRecord({ ...agent, owner });
      child.open(agent.directory);
      return child;
    },
    detach: Effect.sync(() => {
      // No server follows before the computer goes down, which would cut the agent off.
      if (toolHold.isShutdownHeld()) return;
      for (const [child, { unit }] of live) {
        if (!child.busy || !child.holdable) continue;
        child.detach();
        if (unit !== undefined) leftUnits.add(unit);
      }
    }).pipe(Effect.andThen(Deferred.succeed(leaving, undefined)), Effect.asVoid),
  } satisfies AgentHoldersShape;
});

export const layer = Layer.effect(AgentHolders, make);
