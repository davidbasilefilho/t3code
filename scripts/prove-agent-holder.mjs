// Replaces the server while a Claude turn runs (real CLI, fake API, own data) and shows what survives.
//   node scripts/prove-agent-holder.mjs [command|stream|approval|background|turns|subagent|mcp|call] [flags]
// `--off`: no holder (today's behavior). `--crash`: SIGKILL the server. `--no-continue`: that setting off.
// `--then-off`: second server without the holder. `--alone`: no second server. The CLI must end in both.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";

const args = process.argv.slice(2);
const scenario = args.find((arg) => !arg.startsWith("--")) ?? "command";
const holder = !args.includes("--off");
const crash = args.includes("--crash");
const keep = args.includes("--keep");
const alone = args.includes("--alone");
const thenOff = args.includes("--then-off");
const FLAGS = ["--off", "--crash", "--keep", "--alone", "--then-off", "--no-continue"];
const unknown = args.filter((arg) => arg.startsWith("--") && !FLAGS.includes(arg));
NodeAssert.deepEqual(unknown, [], "unknown flags");
const serverDir = NodePath.join(import.meta.dirname, "../apps/server");
const MODEL = "claude-haiku-4-5";
const WORDS = 60;
const started = Date.now();
const log = (text) =>
  console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s ${text}`);

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-agent-holder-"));
const project = NodePath.join(home, "project");
const baseDir = NodePath.join(home, "base");
const bin = NodePath.join(home, "bin");
for (const directory of [project, bin, NodePath.join(baseDir, "userdata")])
  NodeFS.mkdirSync(directory, { recursive: true });
NodeFS.symlinkSync(process.env.CLAUDE_BIN ?? "/usr/bin/claude", NodePath.join(bin, "claude"));
NodeFS.writeFileSync(NodePath.join(project, "README.md"), "# holder\n");
for (const command of [
  ["init", "-q", "-b", "main"],
  ["add", "."],
  ["-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qm", "init"],
])
  NodeChildProcess.execFileSync("git", command, { cwd: project });
NodeFS.writeFileSync(
  NodePath.join(baseDir, "userdata/settings.json"),
  JSON.stringify({
    textGenerationModelSelection: { instanceId: "claudeAgent", model: MODEL },
    ...(args.includes("--no-continue") ? { continueThreadsAfterServerUpdate: false } : {}),
    ...(scenario === "approval" ? { defaultRuntimeMode: "approval-required" } : {}),
  }),
);

// The shell leaves its own pid and its parent's, so the switch can be checked from outside.
const ticks = (count) =>
  `echo $$ > shell.pid; echo $PPID > cli.pid; for i in $(seq 1 ${count}); do echo "tick $i"; echo $i >> ticks.log; sleep 0.5; done; echo finished`;
// Helper scripts keep systemd-run from expanding `$` in its arguments.
const scopedTicksScript = (count) =>
  `#!/bin/sh\necho $$ > shell.pid\nfor i in $(seq 1 ${count}); do echo "tick $i"; echo "$i" >> ticks.log; sleep 0.5; done\necho finished\n`;
const scopedScriptPath = NodePath.join(home, "scoped.sh");
NodeFS.writeFileSync(scopedScriptPath, scopedTicksScript(40), { mode: 0o755 });
const deadScriptPath = NodePath.join(home, "dead.sh");
NodeFS.writeFileSync(deadScriptPath, "#!/bin/sh\necho $$ > dead.pid\nexec sleep 120\n", {
  mode: 0o755,
});
const answer = Array.from({ length: WORDS }, (_, index) => `word${index}`).join(" ");
const bash = (input) => ({ tool: "Bash", input: { description: "Count", ...input } });
const plans = {
  command: [bash({ command: ticks(40) }), { text: answer }],
  scope: [
    bash({
      command: `echo $PPID > cli.pid; systemd-run --user --scope --quiet --collect --slice-inherit -- ${scopedScriptPath}`,
    }),
    { text: answer },
  ],
  stream: [bash({ command: ticks(1) }), { text: answer, delay: 400 }],
  approval: [bash({ command: ticks(4) }), { text: answer }],
  background: [
    bash({ command: ticks(50), run_in_background: true }),
    { text: "Started." },
    { text: answer },
  ],
  // The first turn's command still runs when the server stops in the middle of the second turn.
  turns: [
    bash({ command: ticks(44), run_in_background: true }),
    { text: "First turn." },
    bash({ command: "echo settled" }),
    bash({ command: "touch second; sleep 12" }),
    { text: answer },
  ],
  subagent: [
    {
      tool: "Agent",
      input: { description: "Count", prompt: "SUBAGENT count", subagent_type: "general-purpose" },
    },
    { text: answer },
  ],
  call: [bash({ command: ticks(1) }), { call: true }, { call: true }, { text: answer }],
  mcp: [bash({ command: ticks(30) }), { mcp: true }, { mcp: true }, { text: answer }],
};
const plan = plans[scenario];
NodeAssert.ok(plan, `unknown scenario ${scenario}`);

const requests = [];
let mainStep = 0;
let subagentStep = 0;
const api = NodeHttp.createServer(async (request, response) => {
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const json = (body, status = 200) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (request.url.includes("count_tokens")) return json({ input_tokens: 100 });
  if (!request.url.startsWith("/v1/messages"))
    return json({ type: "error", error: { type: "not_found_error" } }, 404);
  const body = JSON.parse(raw);
  const message = { type: "message", role: "assistant", model: body.model, stop_sequence: null };
  const usage = { input_tokens: 100, output_tokens: 1 };
  if (!body.stream)
    return json({
      ...message,
      id: "msg_title",
      content: [{ type: "text", text: "Title" }],
      stop_reason: "end_turn",
      usage,
    });
  const agent = (body.tools?.length ?? 0) > 1;
  const first = JSON.stringify(body.messages?.[0] ?? "");
  const subagent = agent && first.includes("SUBAGENT count") && !first.includes("PROVE holder");
  let step = { text: "ok" };
  if (subagent)
    step =
      [bash({ command: ticks(40) }), { text: "The subagent counted." }][subagentStep++] ?? step;
  else if (agent) step = plan[mainStep++] ?? step;
  if (step.call) {
    const tool = body.tools.find(({ name }) => name === "mcp__t3-code__request_secret");
    step = tool
      ? { tool: tool.name, input: { label: "Proof", reason: "Stays open during the switch" } }
      : { tool: "ToolSearch", input: { query: "select:mcp__t3-code__request_secret" } };
  }
  if (step.mcp) {
    const tool = body.tools.find(({ name }) => name === "mcp__t3-code__list_thread_issues");
    step = tool
      ? { tool: tool.name, input: {} }
      : { tool: "ToolSearch", input: { query: "select:mcp__t3-code__list_thread_issues" } };
  }
  const last = body.messages?.at(-1)?.content;
  requests.push({
    agent,
    subagent,
    step,
    tools: (body.tools ?? []).map(({ name }) => name),
    results: Array.isArray(last) ? last.filter(({ type }) => type === "tool_result") : [],
    last: JSON.stringify(last ?? ""),
  });
  if (agent)
    log(
      `API request ${requests.length}${subagent ? " (subagent)" : ""}: ${JSON.stringify(step).slice(0, 80)}`,
    );
  response.writeHead(200, { "content-type": "text/event-stream" });
  const event = (type, data) =>
    response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const id = `msg_${requests.length}`;
  event("message_start", { message: { ...message, id, content: [], stop_reason: null, usage } });
  if (step.tool) {
    event("content_block_start", {
      index: 0,
      content_block: {
        type: "tool_use",
        id: `toolu_${requests.length}`,
        name: step.tool,
        input: {},
      },
    });
    event("content_block_delta", {
      index: 0,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(step.input) },
    });
  } else {
    event("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    for (const [index, word] of step.text.split(" ").entries()) {
      if (step.delay) await NodeTimersPromises.setTimeout(step.delay);
      event("content_block_delta", {
        index: 0,
        delta: { type: "text_delta", text: `${index ? " " : ""}${word}` },
      });
    }
  }
  event("content_block_stop", { index: 0 });
  event("message_delta", {
    delta: { stop_reason: step.tool ? "tool_use" : "end_turn", stop_sequence: null },
    usage: { output_tokens: 10 },
  });
  event("message_stop", {});
  response.end();
});
await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));

const freePort = () =>
  new Promise((resolve) => {
    const probe = NodeHttp.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
const env = {
  ...process.env,
  PATH: `${bin}:${process.env.PATH}`,
  HOME: home,
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.address().port}`,
  ANTHROPIC_API_KEY: "sk-proof",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  OTEL_SDK_DISABLED: "true",
  T3CODE_DEV_SEED: "0",
  T3CODE_KEEP_AGENTS: holder ? "1" : "0",
};
for (const name of Object.keys(env))
  if (
    /^(CLAUDE(CODE$|_(CODE_(?!DISABLE)|CONFIG|SESSION|EFFORT|PID))|ANTHROPIC_AUTH|OMARCHY|T3CODE_HOME$|T3CODE_(THREAD|AGENT))/.test(
      name,
    )
  )
    delete env[name];

const startServer = async () => {
  const port = await freePort();
  const output = NodeFS.openSync(NodePath.join(home, `server-${port}.log`), "w");
  const child = NodeChildProcess.spawn(
    process.execPath,
    [
      "src/bin.ts",
      "serve",
      "--base-dir",
      baseDir,
      "--port",
      `${port}`,
      "--host",
      "127.0.0.1",
      project,
    ],
    { cwd: serverDir, env, stdio: ["ignore", output, output] },
  );
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const runtime = NodePath.join(baseDir, "userdata/server-runtime.json");
  const isMine = () => {
    try {
      return NodeFS.readFileSync(runtime, "utf8").includes(`${port}`);
    } catch {
      return false;
    }
  };
  await until(isMine, 90_000, "the server's runtime state");
  log(`server ${child.pid} is up on port ${port}`);
  return { child, port, exited };
};
const cli = (...command) =>
  new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      process.execPath,
      ["src/bin.ts", ...command, "--base-dir", baseDir],
      { cwd: serverDir, env },
      (error, stdout, stderr) =>
        error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve({ stdout, stderr }),
    );
  });
const until = async (check, ms, what) => {
  for (const end = Date.now() + ms; Date.now() < end; await NodeTimersPromises.setTimeout(100)) {
    const value = check();
    if (value) return value;
  }
  throw new Error(`Timed out waiting for ${what}`);
};
const rows = (table) => {
  const database = new NodeSqlite.DatabaseSync(NodePath.join(baseDir, "userdata/statev2.sqlite"), {
    readOnly: true,
  });
  try {
    return database
      .prepare(`SELECT payload_json FROM orchestration_v2_projection_${table}`)
      .all()
      .map((row) => JSON.parse(row.payload_json));
  } finally {
    database.close();
  }
};
const file = (name) => {
  try {
    return NodeFS.readFileSync(NodePath.join(project, name), "utf8").trim();
  } catch {
    return "";
  }
};
/** The process and when it started, so a reused pid does not look like a survivor. */
const identity = (pid) => {
  if (!pid) return undefined;
  try {
    const stat = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return fields[0] === "Z" ? undefined : `${pid}@${fields[19]}`;
  } catch {
    return undefined;
  }
};
const dispatch = async (port, command) => {
  const token = (await cli("auth", "session", "issue", "--token-only")).stdout.trim();
  const { ticket } = await fetch(`http://127.0.0.1:${port}/api/auth/websocket-ticket`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  }).then((reply) => reply.json());
  const protocol = /ORCHESTRATION_PROTOCOL_VERSION = (\d+)/.exec(
    NodeFS.readFileSync(
      NodePath.join(serverDir, "../../packages/contracts/src/environment.ts"),
      "utf8",
    ),
  )?.[1];
  const socket = new WebSocket(
    `ws://127.0.0.1:${port}/ws?orchestrationProtocol=${protocol}&wsTicket=${encodeURIComponent(ticket)}`,
  );
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  const reply = new Promise((resolve) => (socket.onmessage = ({ data }) => resolve(data)));
  socket.send(
    JSON.stringify({
      _tag: "Request",
      id: "1",
      tag: "orchestration.dispatchCommand",
      payload: command,
      headers: [],
    }),
  );
  log(`answered the question: ${String(await reply).slice(0, 160)}`);
  socket.close();
};

let server;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.once(signal, () => {
    server?.child.kill("SIGTERM");
    process.exit(1);
  });
let failed = true;
try {
  server = await startServer();
  await cli("project", "add", project);
  await cli(
    "thread",
    "start",
    "--provider",
    "claudeAgent",
    "--model",
    MODEL,
    project,
    "PROVE holder",
  );
  const pendingRequest = () =>
    rows("runtime_requests").find(
      ({ status, kind }) => status === "pending" && kind !== "auth_refresh",
    );
  if (scenario === "approval") await until(pendingRequest, 60_000, "the permission question");
  else
    await until(
      () =>
        file("ticks.log").split("\n").length >= 4 ||
        (["stream", "call"].includes(scenario) && file("ticks.log")),
      60_000,
      "the command",
    );
  if (scenario === "stream") {
    await until(() => requests.some(({ step }) => step.text === answer), 60_000, "the answer");
    await NodeTimersPromises.setTimeout(4_000);
  }
  if (scenario === "call")
    await until(
      () => rows("turn_items").some(({ type }) => type === "secret_request"),
      60_000,
      "the open T3 Code call",
    );
  if (scenario === "background")
    await until(
      () => rows("runs").some(({ status }) => status === "completed"),
      60_000,
      "the first turn's end",
    );
  if (scenario === "turns") {
    await until(() => rows("runs")[0]?.status === "completed", 60_000, "the first turn's end");
    await cli("thread", "send", rows("runs")[0].threadId, "Again");
    await until(() => NodeFS.existsSync(NodePath.join(project, "second")), 60_000, "turn two");
  }
  await NodeTimersPromises.setTimeout(1_000);
  const settled = rows("turn_items").filter(
    ({ type, status, input }) =>
      status === "completed" &&
      (type === "assistant_message" || (type === "command_execution" && /settled/.test(input))),
  );
  const before = { cli: identity(file("cli.pid")), shell: identity(file("shell.pid")) };
  const ticksBefore = file("ticks.log").split("\n").length;
  const partial = rows("messages").findLast(({ role }) => role === "assistant")?.text ?? "";
  if (holder && before.cli) {
    const stat = NodeFS.readFileSync(`/proc/${file("cli.pid")}/stat`, "utf8");
    const parent = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1];
    const memory = NodeFS.readFileSync(`/proc/${parent}/smaps_rollup`, "utf8");
    const kB = (name) => new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(memory)?.[1];
    log(`holder memory: ${kB("Rss")} kB resident, ${kB("Pss")} kB with shared pages split`);
  }
  log(
    `before the switch: cli ${before.cli}, command ${before.shell}, tick ${ticksBefore}, last text "${partial.slice(-20)}"`,
  );

  if (holder && scenario !== "call") {
    const asked = Date.now();
    const prepared = await cli("prepare-restart", "--wait", "1s", "--hold-for", "1s").catch(
      (error) => ({ stdout: error.message }),
    );
    log(`safe to restart after ${Date.now() - asked} ms: ${prepared.stdout.trim().slice(0, 200)}`);
  }
  const stopping = Date.now();
  server.child.kill(crash ? "SIGKILL" : "SIGTERM");
  await server.exited;
  log(
    `server ${server.child.pid} ended after ${Date.now() - stopping} ms (${crash ? "SIGKILL" : "SIGTERM"})`,
  );
  let dead;
  let deadChild;
  if (scenario === "scope") {
    const ownedSlice = `app-t3code-agents-${NodeCrypto.createHash("sha256").update(NodePath.join(baseDir, "userdata")).digest("hex").slice(0, 12)}.slice`;
    deadChild = NodeChildProcess.spawn(
      "systemd-run",
      ["--user", "--scope", "--quiet", "--collect", `--slice=${ownedSlice}`, "--", deadScriptPath],
      { cwd: project, env: { ...env, T3CODE_THREAD_ID: "gone-thread" }, stdio: "ignore" },
    );
    deadChild.unref();
    dead = await until(() => identity(file("dead.pid")), 10_000, "the gone agent's scope");
    log(`started gone agent scope: ${dead} in ${ownedSlice}`);
  }
  await NodeTimersPromises.setTimeout(1_000);
  log(`without a server: tick ${file("ticks.log").split("\n").length}`);
  if (alone) {
    server = undefined;
    const isGone = () => !identity(file("cli.pid")) && !identity(file("shell.pid"));
    const ended = await until(isGone, 140_000, "the CLI's end").catch(() => false);
    log(`no server came back: the CLI and its command ${ended ? "ended" : "STILL RUN"}`);
    failed = !ended;
  } else {
    if (thenOff) env.T3CODE_KEEP_AGENTS = "0";
    server = await startServer();
    log(`the switch took ${Date.now() - stopping} ms`);

    if (scenario === "approval") {
      const request = await until(pendingRequest, 60_000, "the question on the new server").catch(
        () => undefined,
      );
      log(
        `question on the new server: ${request ? `${request.kind}, ${request.responseCapability.type}` : "gone"}`,
      );
      if (request?.responseCapability.type === "live")
        await dispatch(server.port, {
          type: "runtime-request.respond",
          commandId: `command:proof:${Date.now()}`,
          threadId: rows("runs")[0].threadId,
          requestId: request.id,
          decision: "accept",
        });
    }
    await NodeTimersPromises.setTimeout(2_000);
    const after = { cli: identity(file("cli.pid")), shell: identity(file("shell.pid")) };
    const deadAfter = scenario === "scope" ? identity(file("dead.pid")) : undefined;
    log(
      `after the switch: cli ${after.cli}, command ${after.shell}, tick ${file("ticks.log").split("\n").length}${scenario === "scope" ? `, gone ${deadAfter ?? "stopped"}` : ""}`,
    );
    const last = () =>
      rows("runs")
        .toSorted((a, b) => a.ordinal - b.ordinal)
        .at(-1);
    await until(
      () =>
        rows("messages").some(({ text, streaming }) => !streaming && text.trim() === answer) &&
        last()?.status === "completed",
      90_000,
      "the whole answer",
    ).catch((error) => log(error.message));

    let followUp;
    if (scenario === "command" && holder && !thenOff) {
      const reply = await cli("thread", "send", "--wait", rows("runs")[0].threadId, "Again");
      followUp = reply.stdout.includes("ok") && identity(file("cli.pid")) === before.cli;
    }
    if (["subagent", "turns"].includes(scenario)) {
      const { ordinal } = last();
      const isDone = () => rows("subagents").every(({ status }) => status === "completed");
      await until(isDone, 60_000, "the subagent's end").catch((error) => log(error.message));
      // The end of background work wakes the thread, and that turn starts a moment later.
      const isWoken = () => last().ordinal > ordinal && last().status === "completed";
      await until(isWoken, 20_000, "the last turn").catch(() => {});
    }
    console.log("\nruns:");
    for (const run of rows("runs")) console.log(`  ${run.ordinal} ${run.status} ${run.id}`);
    console.log("transcript:");
    for (const item of rows("turn_items").toSorted((a, b) => a.ordinal - b.ordinal))
      console.log(
        `  run ${rows("runs").find(({ id }) => id === item.runId)?.ordinal ?? "-"} ${item.type} ${item.status} ${JSON.stringify(item.text ?? item.message ?? item.output ?? item.result ?? item.title ?? "").slice(0, 100)}`,
      );
    const checks = {
      "same CLI process":
        scenario === "approval" ? undefined : before.cli !== undefined && before.cli === after.cli,
      "same command process": ["approval", "stream", "call"].includes(scenario)
        ? undefined
        : before.shell !== undefined && before.shell === after.shell,
      "gone agent scope was stopped":
        scenario === "scope" ? dead !== undefined && deadAfter === undefined : undefined,
      "command ran once, every tick in order":
        file("ticks.log") ===
        Array.from(
          { length: file("ticks.log").split("\n").length },
          (_, index) => `${index + 1}`,
        ).join("\n"),
      "one start of the command":
        requests.filter(({ step }) => step.input?.command?.includes("ticks.log")).length === 1,
      "answer whole and in order on the new server":
        rows("messages").filter(({ text }) => text.trim() === answer).length === 1,
      "what was settled stays where it was, once":
        scenario === "turns"
          ? settled.length === 2 &&
            settled.every(({ id, runId, text }) => {
              const same = rows("turn_items").filter(
                (item) => item.id === id || (text !== undefined && item.text === text),
              );
              return same.length === 1 && same[0].runId === runId;
            })
          : undefined,
      "last run completed": last()?.status === "completed",
      "the next message reaches the same CLI": followUp,
      "nothing left running": rows("turn_items").every(
        ({ status }) => !["running", "waiting", "pending"].includes(status),
      ),
      "the open T3 call was told to try again":
        scenario === "call"
          ? requests.some(({ last }) => last.includes("T3 Code restarted before this call"))
          : undefined,
      "T3 tool answered after the switch":
        scenario === "mcp"
          ? requests.some(({ results }) =>
              results.some(
                ({ content, is_error }) =>
                  !is_error &&
                  /issues/.test(JSON.stringify(content)) &&
                  !/No matching/.test(JSON.stringify(content)),
              ),
            )
          : undefined,
    };
    console.log("results:");
    for (const [name, passed] of Object.entries(checks))
      if (passed !== undefined) console.log(`  ${passed ? "yes" : "NO "} ${name}`);
    if (scenario === "mcp")
      console.log(
        `  T3 tool after the switch: ${JSON.stringify(requests.findLast(({ results, subagent }) => !subagent && results.length)?.results).slice(0, 300)}`,
      );
    failed = Object.values(checks).includes(false);
  }
} finally {
  if (server) {
    server.child.kill("SIGTERM");
    await server.exited;
  }
  const deadPid = Number(file("dead.pid"));
  if (deadPid > 0 && identity(String(deadPid))) {
    try {
      process.kill(deadPid, "SIGKILL");
    } catch {}
  }
  const holders = NodePath.join(
    process.env.XDG_RUNTIME_DIR ?? "/tmp",
    `t3code-agents-${NodeCrypto.createHash("sha256").update(NodePath.join(baseDir, "userdata")).digest("hex").slice(0, 12)}`,
  );
  // Only a killed holder leaves its files, and the next server with holders removes them.
  if (holder && !thenOff) {
    const isEmpty = () => NodeFS.readdirSync(holders).every((name) => name.endsWith(".sh"));
    const ended = await until(isEmpty, 10_000, "the agents").catch(() => false);
    console.log(`  ${ended ? "yes" : "NO "} idle CLI ended with the last server`);
    NodeFS.rmSync(holders, { recursive: true, force: true });
  }
  api.closeAllConnections();
  api.close();
  if (keep) console.log(`kept ${home}`);
  else NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exitCode = failed ? 1 : 0;
