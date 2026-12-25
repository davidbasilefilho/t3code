// Owns one agent CLI's pipes, so the CLI outlives the server that started it. It keeps the CLI's
// output until a server lets it go (`!settled N`) and hands it, unread, to each server that connects.
// Lines starting with `!` are between the server and this process; the rest belong to the CLI.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");

const [socketPath, command, ...args] = process.argv.slice(2);
const { T3CODE_HOLDER_GRACE_MS, T3CODE_HOLDER_CWD, ...env } = process.env;
delete env.ELECTRON_RUN_AS_NODE;
const graceMs = Number(T3CODE_HOLDER_GRACE_MS) || 120_000;
const MAX_WAITING_BYTES = 256 * 1024 * 1024;
// The CLI goes on after its pipes close, so its group ends with the pipe only this process holds.
const WATCH = [
  "{ trap '' TERM; read -r _ <&3; kill -TERM 0; sleep 5; kill -KILL 0; } </dev/null >/dev/null 2>&1 &",
  'cd -P -- "$1" || exit 125',
  "shift",
  'exec "$@" 3<&-',
].join("\n");

let cli;
let server;
let lines = [];
let dropped = 0;
let waitingBytes = 0;
let ended;
let grace;

const killGroup = (signal) => {
  try {
    process.kill(-cli.pid, signal);
  } catch {}
};
const splitLines = (onLine) => {
  let rest = [];
  return (chunk) => {
    let from = 0;
    for (let at; (at = chunk.indexOf(10, from)) !== -1; from = at + 1) {
      onLine(Buffer.concat([...rest, chunk.subarray(from, at + 1)]));
      rest = [];
    }
    if (from < chunk.length) rest.push(chunk.subarray(from));
  };
};
const tell = (name, value) => server?.write(`!${name} ${JSON.stringify(value)}\n`);
const finish = () => {
  fs.rmSync(socketPath, { force: true });
  fs.rmSync(`${socketPath}.json`, { force: true });
  if (server) server.end(() => process.exit(0));
  else process.exit(0);
};
const waitForServer = () => {
  clearTimeout(grace);
  // Nobody took over: an agent without a server must not go on working unseen.
  grace = setTimeout(() => {
    if (cli) killGroup("SIGTERM");
    setTimeout(finish, cli ? 5_000 : 0);
  }, graceMs);
};

const start = () => {
  cli = spawn("/bin/sh", ["-c", WATCH, "t3-claude", T3CODE_HOLDER_CWD || ".", command, ...args], {
    env,
    detached: true,
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  cli.stdin.on("error", () => {});
  const onLine = splitLines((line) => {
    lines.push(line);
    if (server) return server.write(line);
    waitingBytes += line.length;
    if (waitingBytes > MAX_WAITING_BYTES) cli.stdout.pause();
  });
  cli.stdout.on("data", onLine);
  cli.stderr.setEncoding("utf8").on("data", (text) => tell("stderr", text));
  cli.once("error", (error) => tell("stderr", String(error)));
  cli.once("exit", () => killGroup("SIGKILL"));
  // After "exit", when the last output has been read.
  cli.once("close", (code, signal) => {
    ended = { code, signal };
    tell("exit", ended);
    if (server) finish();
  });
};

const onCommand = (text) => {
  const [name, value] = text.split(" ");
  if (name === "!settled") {
    const count = Math.max(0, Number(value) - dropped);
    dropped += lines.splice(0, count).length;
  } else if (name === "!end") cli.stdin.end();
  else if (name === "!kill") killGroup(value);
};

net
  .createServer((socket) => {
    clearTimeout(grace);
    server?.destroy();
    server = socket;
    waitingBytes = 0;
    socket.on("error", () => {});
    socket.once("close", () => {
      if (server !== socket) return;
      server = undefined;
      waitForServer();
    });
    socket.on(
      "data",
      splitLines((line) => {
        if (line[0] === 33) onCommand(line.toString().trimEnd());
        else cli.stdin.write(line);
      }),
    );
    // The first server connects once it has recorded this process, so an unrecorded CLI never runs.
    if (!cli) start();
    tell("hello", { pid: cli.pid, seen: dropped, replay: lines.length });
    for (const line of lines) socket.write(line);
    cli.stdout.resume();
    if (ended) {
      tell("exit", ended);
      finish();
    }
  })
  .listen(socketPath, waitForServer);
process.on("SIGTERM", () => {});
process.on("SIGHUP", () => {});
