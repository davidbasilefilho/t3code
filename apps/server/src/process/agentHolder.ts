// oxlint-disable effecttsgo/node-builtin-import -- the Claude SDK's spawn hook takes a synchronous ChildProcess-shaped object.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { rawAsset } from "../rawAsset.ts";

/** Turns the prototype on. Linux only, and only for Claude. */
export const AGENT_HOLDER_ENV = "T3CODE_CLAUDE_HOLDER";
const CONNECT_ATTEMPTS = 500;
const CONNECT_INTERVAL_MS = 20;

const HeldAgent = Schema.Struct({
  threadId: Schema.String,
  socketPath: Schema.String,
  pid: Schema.Int,
  unit: Schema.optionalKey(Schema.String),
});
export type HeldAgent = typeof HeldAgent.Type;
const decodeHeldAgent = Schema.decodeUnknownSync(Schema.fromJsonString(HeldAgent));
const decodeHello = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ seen: Schema.Int, replay: Schema.Int })),
);
const decodeExit = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      code: Schema.NullOr(Schema.Int),
      signal: Schema.NullOr(Schema.String),
    }),
  ),
);
const decodeText = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.String));
const decodeType = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ type: Schema.String })),
);
const decodeRoster = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ tasks: Schema.Array(Schema.Unknown) })),
);

/** The CLI as the Claude SDK sees it. Its pipes run over the holder's socket. */
export class HeldProcess extends NodeEvents.EventEmitter {
  pid: number | undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  /** The server is stopping and leaves the CLI to the next one. */
  detached = false;
  readonly stdout = new NodeStream.PassThrough();
  readonly stderr = new NodeStream.PassThrough();
  readonly stdin: NodeStream.Writable;
  private socket: NodeNet.Socket | undefined;
  private queued: Array<string | Uint8Array> = [];
  private nextLine = 0;
  private replayEnd = 0;
  private turnOpen = false;
  private backgroundTasks = 0;
  /** Everything before this line belongs to turns that ended and left no background work. */
  private settledLine: number | undefined;

  constructor() {
    super();
    this.stdin = new NodeStream.Writable({
      write: (chunk: Buffer, _encoding, done) => {
        if (chunk.subarray(0, 40).includes('"type":"user"')) this.beginTurn();
        this.send(chunk);
        done();
      },
      final: (done) => {
        this.end("!end\n");
        done();
      },
    });
  }

  /** A turn or background work that ending the CLI would cut off. */
  get busy() {
    return this.turnOpen || this.backgroundTasks > 0;
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    if (this.exitCode !== null || this.signalCode !== null) return false;
    this.killed = true;
    this.end(`!kill ${signal}\n`);
    return true;
  }

  detach() {
    this.detached = true;
    this.socket?.destroy();
  }

  connect(socketPath: string, attempt = 0) {
    if (this.detached || this.exitCode !== null) return;
    const socket = NodeNet.connect(socketPath);
    socket.once("connect", () => {
      this.socket = socket;
      for (const chunk of this.queued.splice(0)) socket.write(chunk);
    });
    socket.on("error", () => {});
    socket.once("close", () => {
      if (this.socket === undefined && attempt < CONNECT_ATTEMPTS)
        // oxlint-disable-next-line effecttsgo/global-timers -- a socket callback, outside any fiber.
        setTimeout(() => this.connect(socketPath, attempt + 1), CONNECT_INTERVAL_MS);
      else if (!this.detached) this.exited(null, "SIGKILL");
    });
    let rest: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => {
      let from = 0;
      for (let at; (at = chunk.indexOf(10, from)) !== -1; from = at + 1) {
        this.receive(Buffer.concat([...rest, chunk.subarray(from, at + 1)]));
        rest = [];
      }
      if (from < chunk.length) rest.push(chunk.subarray(from));
    });
  }

  private send(chunk: string | Uint8Array) {
    if (this.detached) return;
    if (this.socket === undefined) this.queued.push(chunk);
    else this.socket.write(chunk);
  }

  private end(command: string) {
    // A stopping server closes its queries. The CLI it left behind must not hear that.
    if (this.detached) process.nextTick(() => this.exited(0, null));
    else this.send(command);
  }

  private beginTurn() {
    if (this.settledLine !== undefined) this.send(`!settled ${this.settledLine}\n`);
    this.settledLine = undefined;
    this.turnOpen = true;
  }

  private receive(line: Buffer) {
    if (line[0] === 33) return this.receiveControl(line.toString());
    const index = this.nextLine++;
    const head = line.subarray(0, 80).toString("latin1");
    // The answer to this server's `initialize` lists the questions still open, so a replayed one
    // is answered already. It does not list hooks, and answering a hook twice changes nothing.
    if (
      index < this.replayEnd &&
      head.startsWith('{"type":"control_') &&
      !line.includes('"subtype":"hook_callback"')
    )
      return;
    if (head.includes('"subtype":"background_tasks_changed"'))
      this.backgroundTasks = decodeRoster(line.toString()).tasks.length;
    else if (head.includes('"subtype":"init"')) this.turnOpen = true;
    // A result's keys come in no fixed order, unlike the other frames.
    else if (!head.startsWith('{"type":') && decodeType(line.toString()).type === "result")
      this.turnOpen = false;
    this.settledLine = this.busy ? undefined : index + 1;
    this.stdout.write(line);
  }

  private receiveControl(line: string) {
    const [name] = line.split(" ", 1);
    const value = line.slice((name?.length ?? 0) + 1);
    if (name === "!hello") {
      const { seen, replay } = decodeHello(value);
      this.nextLine = seen;
      this.replayEnd = seen + replay;
    } else if (name === "!stderr") this.stderr.write(decodeText(value));
    else if (name === "!exit") {
      const { code, signal } = decodeExit(value);
      this.exited(code, signal as NodeJS.Signals | null);
    }
  }

  private exited(code: number | null, signal: NodeJS.Signals | null) {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.exitCode = code;
    this.signalCode = signal;
    this.stdout.end();
    this.stderr.end();
    this.emit("exit", code, signal);
  }
}

export interface AgentHoldersShape {
  /** CLIs a previous server left running, which this one has not taken over yet. */
  readonly inherited: ReadonlyMap<string, HeldAgent>;
  /** Whether the thread's CLI survives this server's stop, or survived the previous one's. */
  readonly isHeld: (threadId: string) => boolean;
  readonly holderCommand: (command: string) => {
    readonly socketPath: string;
    readonly command: string;
    readonly args: ReadonlyArray<string>;
  };
  readonly launch: (input: {
    readonly socketPath: string;
    readonly threadId: string;
    readonly unit: string | undefined;
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly cwd: string | undefined;
    readonly env: NodeJS.ProcessEnv;
    readonly register: ((pid: number) => () => void) | undefined;
  }) => HeldProcess;
  readonly attach: (agent: HeldAgent) => HeldProcess;
  /** Leaves every working CLI to the next server. An idle one ends with its session as usual. */
  readonly detach: Effect.Effect<void>;
}

export const AgentHolders = Context.Reference<AgentHoldersShape | undefined>(
  "t3/process/agentHolder/AgentHolders",
  { defaultValue: () => undefined },
);

const readLiveAgent = (record: string) => {
  try {
    const agent = decodeHeldAgent(NodeFS.readFileSync(record, "utf8"));
    // The socket's random name in its argv tells the holder from a process that reused its pid.
    const argv = NodeFS.readFileSync(`/proc/${agent.pid}/cmdline`, "utf8");
    return argv.includes(agent.socketPath) ? agent : undefined;
  } catch {
    return undefined;
  }
};

const make = Effect.gen(function* () {
  const environment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  if (platform !== "linux" || environment[AGENT_HOLDER_ENV] !== "1") return undefined;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const execPath = yield* HostProcess.ExecutablePath;
  // A socket path holds 107 bytes, so it cannot sit under the state directory.
  const directory = NodePath.join(
    environment.XDG_RUNTIME_DIR ?? "/tmp",
    `t3code-agents-${NodeCrypto.createHash("sha256").update(stateDir).digest("hex").slice(0, 12)}`,
  );
  NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
  // A file, because systemd-run expands `${...}` in the arguments it is given. Its name follows its
  // content, so an update never changes a holder that still runs.
  const source = rawAsset("process/agentHolder.raw.cjs");
  const holderPath = NodePath.join(
    directory,
    `${NodeCrypto.createHash("sha256").update(source).digest("hex").slice(0, 12)}.cjs`,
  );
  NodeFS.writeFileSync(holderPath, source);
  const recordPath = (agent: Pick<HeldAgent, "socketPath">) => `${agent.socketPath}.json`;
  const inherited = new Map<string, HeldAgent>();
  for (const file of NodeFS.readdirSync(directory)) {
    if (!file.endsWith(".json")) continue;
    const record = NodePath.join(directory, file);
    const agent = readLiveAgent(record);
    if (agent === undefined) NodeFS.rmSync(record, { force: true });
    else inherited.set(agent.threadId, agent);
  }
  const live = new Map<HeldProcess, HeldAgent>();
  const own = (child: HeldProcess, agent: HeldAgent) => {
    live.set(child, agent);
    child.once("exit", () => {
      if (child.detached) return;
      live.delete(child);
      NodeFS.rmSync(recordPath(agent), { force: true });
    });
    child.connect(agent.socketPath);
  };
  return {
    inherited,
    isHeld: (threadId) =>
      inherited.has(threadId) ||
      [...live].some(([child, agent]) => agent.threadId === threadId && child.busy),
    holderCommand: (command) => {
      const socketPath = NodePath.join(directory, NodeCrypto.randomUUID());
      return {
        socketPath,
        command: execPath,
        args: ["--max-semi-space-size=1", holderPath, socketPath, command],
      };
    },
    launch: ({ socketPath, threadId, unit, command, args, cwd, env, register }) => {
      const child = new HeldProcess();
      // Not through the process launcher: it waits for its commands before the server can exit.
      const holder = NodeChildProcess.spawn(command, args, {
        env: { ...env, ELECTRON_RUN_AS_NODE: "1", T3CODE_HOLDER_CWD: cwd },
        detached: true,
        stdio: "ignore",
      });
      holder.unref();
      holder.once("error", (error) => child.emit("error", error));
      holder.once("spawn", () => {
        const pid = holder.pid ?? 0;
        child.pid = pid;
        // The holder starts the CLI on the first connection, so the CLI never runs unrecorded.
        const forget = register?.(pid);
        const agent = { threadId, socketPath, pid, ...(unit === undefined ? {} : { unit }) };
        NodeFS.writeFileSync(recordPath(agent), JSON.stringify(agent));
        child.once("exit", () => {
          if (!child.detached) forget?.();
        });
        own(child, agent);
        child.emit("spawn");
      });
      return child;
    },
    attach: (agent) => {
      inherited.delete(agent.threadId);
      const child = new HeldProcess();
      child.pid = agent.pid;
      own(child, agent);
      return child;
    },
    detach: Effect.sync(() => {
      for (const child of live.keys()) if (child.busy) child.detach();
    }),
  } satisfies AgentHoldersShape;
});

export const layer = Layer.effect(AgentHolders, make);
