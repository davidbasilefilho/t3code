// beside.mjs <unpacked app folder> [out.json]: what T3 Code and working agents take from a game that runs beside them.
// Opens the packaged app off screen with its own data, starts real Claude agents that talk to a model on this machine (no
// account, no tokens), and lets them work. Memory is what the kernel counts for each process, compressed part included.
//   AGENTS=6 agents, SECONDS_=120 measured, WARM=60 before it, DB=<statev2.sqlite> a copy of a real list (only numbers leave),
//   VIEW=<thread id> the thread on screen, SHOT=<file.png> a picture of it, STEPS=<file.mjs> does something in
//   the window first (its default export) and decides what the model answers (`model`), CLIENT=<json> the settings of the window, KEEP=1 leaves the folder.
import { spawn, spawnSync, execFile, execFileSync } from "node:child_process"; import fs from "node:fs"; import http from "node:http"; import path from "node:path";
import { promisify } from "node:util"; import { setTimeout as sleep } from "node:timers/promises";
// The copied list names real folders, and an agent in it that goes on would write there: they are read-only for the run.
const real = [path.join(process.env.HOME, "dev"), path.join(process.env.HOME, ".t3")].filter((d) => fs.existsSync(d));
if (!process.env.BESIDE_SHUT) { const r = spawnSync("bwrap", ["--die-with-parent", "--dev-bind", "/", "/", ...real.flatMap((d) => ["--ro-bind", d, d]), process.execPath, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, BESIDE_SHUT: "1" } }); if (r.error) throw r.error; process.exit(r.status ?? 1); }
const app = path.resolve(process.argv[2]), out = process.argv[3];
const N = Number(process.env.AGENTS ?? 6), W = Number(process.env.SECONDS_ ?? 120), WARM = Number(process.env.WARM ?? 60);
const root = path.join(process.env.HOME, ".cache/t3-beside"); fs.mkdirSync(root, { recursive: true });
const home = fs.mkdtempSync(path.join(root, "run-")), t3 = path.join(home, "t3"), data = path.join(t3, "userdata"), bin = path.join(home, "bin");
for (const d of [data, bin]) fs.mkdirSync(d, { recursive: true });
fs.symlinkSync(process.env.CLAUDE_BIN ?? "/usr/bin/claude", path.join(bin, "claude"));
if (process.env.DB) fs.copyFileSync(process.env.DB, path.join(data, "statev2.sqlite"), fs.constants.COPYFILE_FICLONE);
fs.writeFileSync(path.join(data, "settings.json"), JSON.stringify({ textGenerationModelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" }, ...JSON.parse(process.env.SETTINGS ?? "{}") }));
if (process.env.CLIENT) fs.writeFileSync(path.join(data, "client-settings.json"), process.env.CLIENT);
const project = path.join(home, "project"); fs.mkdirSync(project);
for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(project, `file${i}.txt`), `line ${i} of a file that an agent reads\n`.repeat(400));
for (const c of [["init", "-q", "-b", "main"], ["add", "."], ["-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qm", "init"]]) execFileSync("git", c, { cwd: project });
// The model: each agent reads files, runs commands with long output and writes, over and over.
let calls = 0; const steps = process.env.STEPS && (await import(path.resolve(process.env.STEPS))), custom = steps?.model;
const api = http.createServer(async (req, res) => {
  let raw = ""; for await (const c of req) raw += c;
  if (req.url.includes("count_tokens")) return res.end('{"input_tokens":100}');
  if (!req.url.startsWith("/v1/messages")) { res.writeHead(404); return res.end("{}"); }
  const body = JSON.parse(raw), usage = { input_tokens: custom?.tokens?.(body) ?? 100, output_tokens: 1 }, m = { type: "message", role: "assistant", model: body.model, stop_sequence: null };
  if (!body.stream) { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ ...m, id: "t", content: [{ type: "text", text: "Title" }], stop_reason: "end_turn", usage })); }
  const agent = (body.tools?.length ?? 0) > 1, n = body.messages.filter((x) => x.role === "assistant").length, id = ++calls;
  const step = !agent ? { text: "ok" } : custom?.(body, n) ?? (n % 3 === 0 ? { tool: "Read", input: { file_path: path.join(project, `file${n % 60}.txt`) } }
    : n % 3 === 1 ? { tool: "Bash", input: { description: "Work", command: `echo ${n} >> notes-${process.pid}.txt; head -c 20000 file${n % 60}.txt; sleep 1` } } : { text: "I looked at the file and wrote what I found in it. ".repeat(12), then: true });
  res.writeHead(200, { "content-type": "text/event-stream" });
  const ev = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  ev("message_start", { message: { ...m, id: `m${id}`, content: [], stop_reason: null, usage } }); let i = 0;
  if (step.text) { ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); for (const w of step.text.split(" ")) { if (agent) await sleep(25); ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: w + " " } }); } ev("content_block_stop", { index: 0 }); i = 1; }
  const tool = step.then ? { tool: "Bash", input: { description: "Go on", command: "git status --short | head; sleep 1" } } : step.tool ? step : null;
  if (tool) { ev("content_block_start", { index: i, content_block: { type: "tool_use", id: `tu${id}`, name: tool.tool, input: {} } }); ev("content_block_delta", { index: i, delta: { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } }); ev("content_block_stop", { index: i }); }
  ev("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 60 } }); ev("message_stop", {}); res.end();
}); await new Promise((r) => api.listen(0, "127.0.0.1", r));
const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home, XDG_CONFIG_HOME: path.join(home, "config"), XDG_CACHE_HOME: path.join(home, "cache"), XDG_DATA_HOME: path.join(home, "share"), XDG_RUNTIME_DIR: path.join(home, "rt"),
  T3CODE_HOME: t3, ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.address().port}`, ANTHROPIC_API_KEY: "sk-bench", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", OTEL_SDK_DISABLED: "true", T3CODE_DISABLE_AUTO_UPDATE: "1" };
fs.mkdirSync(env.XDG_RUNTIME_DIR, { mode: 0o700 });
for (const k of Object.keys(env)) if (/^(CLAUDE(CODE$|_(CODE_(?!DISABLE_NON)|CONFIG|SESSION|EFFORT|PID))|ANTHROPIC_AUTH|OMARCHY|WAYLAND|DISPLAY$|HYPR|DBUS|ELECTRON|T3CODE_(THREAD|AGENT|MCP|PORT)|NODE_OPTIONS|APPIMAGE|APPDIR)/.test(k)) delete env[k];
if (process.env.BUS) env.DBUS_SESSION_BUS_ADDRESS = env.DBUS_SYSTEM_BUS_ADDRESS = process.env.BUS;
// A virtual screen: the app crashes without one. XVFB names the program when it is not in the path.
// CARD=1 draws with the graphics card instead, on a Wayland screen without a monitor (needs sway).
const card = Boolean(process.env.CARD); let screen;
if (card) {
  const conf = path.join(home, "sway.conf"); fs.writeFileSync(conf, "xwayland disable\noutput HEADLESS-1 mode --custom 1920x1080@180Hz\ndefault_border none\n");
  screen = spawn("sway", ["-c", conf], { env: { ...env, WLR_BACKENDS: "headless", WLR_LIBINPUT_NO_DEVICES: "1", WLR_RENDER_DRM_DEVICE: process.env.CARD === "1" ? "/dev/dri/renderD128" : process.env.CARD }, stdio: ["ignore", "ignore", fs.openSync(path.join(home, "sway.log"), "w")] });
  for (let i = 0; !env.WAYLAND_DISPLAY; i++) { if (i > 100) throw new Error("the screen did not start\n" + fs.readFileSync(path.join(home, "sway.log"), "utf8").slice(-800)); await sleep(100); env.WAYLAND_DISPLAY = fs.readdirSync(env.XDG_RUNTIME_DIR).find((f) => /^wayland-\d+$/.test(f)); }
  env.XDG_SESSION_TYPE = "wayland";
} else {
  screen = spawn(process.env.XVFB ?? "Xvfb", ["-displayfd", "3", "-screen", "0", "1600x1000x24", "-nolisten", "tcp"], { stdio: ["ignore", "ignore", "ignore", "pipe"] });
  env.DISPLAY = ":" + String(await new Promise((r) => screen.stdio[3].once("data", r))).trim(); env.XDG_SESSION_TYPE = "x11";
}
const exe = path.join(app, "t3code"), log = fs.openSync(path.join(home, "app.log"), "w");
const child = spawn(exe, [...(card ? ["--ozone-platform=wayland"] : ["--ozone-platform=x11", "--disable-gpu"]), "--no-sandbox", "--remote-debugging-port=0", ...(process.env.FLAGS?.split(" ") ?? [])], { env, cwd: home, stdio: ["ignore", log, log] });
child.once("exit", (c, s) => { if (process.env.DEBUG) console.log("exit code", c, s, read(path.join(home, "app.log")).split("\n").filter((l) => !/dbus/.test(l)).slice(-25).join("\n")); });
const cli = async (...a) => (await promisify(execFile)(exe, [path.join(app, "resources/app.asar/apps/server/dist/bin.mjs"), ...a, "--base-dir", t3], { env: { ...env, ELECTRON_RUN_AS_NODE: "1" }, maxBuffer: 1 << 26 })).stdout;
const read = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } };
const tree = () => { const kids = new Map(); for (const d of fs.readdirSync("/proc")) { if (!/^\d+$/.test(d)) continue; const s = read(`/proc/${d}/stat`); if (!s) continue; const pp = s.slice(s.lastIndexOf(")") + 2).split(" ")[1]; kids.set(pp, [...(kids.get(pp) ?? []), d]); }
  const all = new Set(), todo = [String(child.pid)]; while (todo.length) { const p = todo.pop(); if (all.has(p)) continue; all.add(p); todo.push(...(kids.get(p) ?? [])); }
  // An agent that outlives the server hangs from the user's manager, so it is found by its data folder.
  for (const d of fs.readdirSync("/proc")) if (/^\d+$/.test(d) && !all.has(d) && read(`/proc/${d}/environ`).includes(`HOME=${home}\0`)) { todo.push(d); while (todo.length) { const p = todo.pop(); if (all.has(p)) continue; all.add(p); todo.push(...(kids.get(p) ?? [])); } }
  return [...all]; };
const kind = (p) => { const c = read(`/proc/${p}/cmdline`).replaceAll("\0", " "), comm = read(`/proc/${p}/comm`).trim(); if (/--type=renderer/.test(c)) return "window"; if (/--type=/.test(c)) return "chromium helpers"; if (/bin\.mjs/.test(c)) return "server";
  if (comm === "claude" || /\/claude( |$)/.test(c.split(" -")[0])) return "agents"; if (c.startsWith(exe)) return p === String(child.pid) ? "main" : "agent holder and proxies"; return "commands"; };
const snap = () => { const r = {}; for (const p of tree()) { const s = read(`/proc/${p}/smaps_rollup`); if (!s) continue; const g = (k) => Number(new RegExp(`^${k}:\\s+(\\d+)`, "m").exec(s)?.[1] ?? 0) / 1024, st = read(`/proc/${p}/stat`), f = st.slice(st.lastIndexOf(")") + 2).split(" "); const k = kind(p);
  const o = (r[k] ??= { mb: 0, n: 0, cpu: {}, wr: {} }); o.mb += g("Pss") + g("SwapPss"); o.n++; o.cpu[p] = (Number(f[11]) + Number(f[12])) / 100; o.wr[p] = Number(/^write_bytes: (\d+)/m.exec(read(`/proc/${p}/io`))?.[1] ?? 0) / 1e6; } return r; };
const stop = () => { for (const p of tree().reverse()) try { process.kill(Number(p), "SIGKILL"); } catch {} screen.kill(); api.close(); if (!process.env.KEEP) fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); };
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(s, () => { stop(); process.exit(1); });
const med = (a) => a.toSorted((x, y) => x - y)[Math.floor(a.length / 2)], r1 = (x) => Math.round(x * 10) / 10;
try {
  for (let i = 0; !read(path.join(data, "server-runtime.json")); i++) { if (i > 900 || child.exitCode !== null) throw new Error("the app did not start\n" + read(path.join(home, "app.log")).slice(-1500)); await sleep(100); }
  await sleep(8000); if (process.env.DEBUG) console.log(read(path.join(data, "server-runtime.json")), tree().map((p) => p + " " + kind(p) + " " + read(`/proc/${p}/cmdline`).replaceAll("\0", " ").slice(0, 90)).join("\n")); const res = { started: N };
  if (N) { await cli("project", "add", project); for (let i = 0; i < N; i++) await cli("thread", "start", project, "Work through the files.", "--title", `Agent ${i}`, "--provider", "claudeAgent", "--model", "claude-haiku-4-5", "--json"); }
  const url = /DevTools listening on ws:\/\/([^/]+)/.exec(read(path.join(home, "app.log")))?.[1];
  const page = async (method, params) => { const t = (await (await fetch(`http://${url}/json`)).json()).find((x) => x.type === "page"), ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
    const answer = new Promise((r) => (ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) r(m.result); })); ws.send(JSON.stringify({ id: 1, method, params })); const a = await answer; ws.close(); return a; };
  if (process.env.VIEW) { const to = `/${read(path.join(data, "environment-id")).trim()}/${encodeURIComponent(process.env.VIEW)}`; await page("Runtime.evaluate", { expression: `location.hash.startsWith("#/") ? (location.hash = "#" + ${JSON.stringify(to)}) : (history.pushState({}, "", ${JSON.stringify(to)}), dispatchEvent(new PopStateEvent("popstate")))` }); await sleep(5000); }
  if (steps?.default) await steps.default({ page, sleep, cli, data, project, child, screen: env.DISPLAY, env, home });
  if (process.env.SHOT) fs.writeFileSync(process.env.SHOT, Buffer.from((await page("Page.captureScreenshot", { format: "png" })).data, "base64"));
  await sleep(WARM * 1000); const c0 = calls, first = snap(), t0 = Date.now(), mem = {}; let last = first;
  while (Date.now() - t0 < W * 1000) { await sleep(5000); last = snap(); for (const [k, o] of Object.entries(last)) (mem[k] ??= []).push([o.mb, o.n]); }
  const s = (Date.now() - t0) / 1000, sum = (key, k) => Object.entries(last[k]?.[key] ?? {}).reduce((a, [p, v]) => a + v - (first[k]?.[key]?.[p] ?? 0), 0);
  let total = 0, t3mb = 0;
  for (const k of Object.keys(mem)) { const mb = med(mem[k].map((x) => x[0])); total += mb; if (!["agents", "commands"].includes(k)) t3mb += mb; res[k] = { mb: r1(mb), processes: med(mem[k].map((x) => x[1])), cpuPercent: r1((sum("cpu", k) / s) * 100), writtenMBmin: r1((sum("wr", k) / s) * 60) }; }
  res.t3codeMB = r1(t3mb); res.totalMB = r1(total); res.modelCallsPerMin = r1(((calls - c0) / s) * 60); res.agentMB = N ? r1((res.agents?.mb ?? 0) / Math.max(1, res.agents?.processes ?? 1)) : 0;
  console.log(JSON.stringify(res, null, 1)); if (out) fs.writeFileSync(out, JSON.stringify(res));
} finally { stop(); }
