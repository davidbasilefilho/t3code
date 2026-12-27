import { spawn, execFile, execFileSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import net from "node:net"; import { promisify } from "node:util";
import { createRequire } from "node:module";
export const HERE = import.meta.dirname;
export const SEED = path.join(HERE, "seed");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = promisify(execFile);
export const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
export const playwright = (checkout) => createRequire(path.join(checkout, "scripts/package.json"))("playwright-core");
export function envFor(home) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("T3") || k.startsWith("VITE_") || k.startsWith("CLAUDE") || k === "XDG_CONFIG_HOME") delete env[k];
  return { ...env, HOME: home, USERPROFILE: home, PATH: `${home}/base/bin:${env.PATH}`, OTEL_SDK_DISABLED: "true", T3CODE_DEV_SEED: "0",
    T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0", T3CODE_ENVIRONMENT_LABEL: "Bench", T3CODE_ENVIRONMENT_MACHINE_KIND: "laptop", T3CODE_LINEAR_API_URL: "http://127.0.0.1:13997/graphql" };
}
export function descendants(pid) {
  const rows = execFileSync("ps", ["-eo", "pid=,ppid="]).toString().trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const out = []; const todo = [pid];
  while (todo.length) { const p = todo.pop(); for (const [c, pp] of rows) if (pp === p) { out.push(c); todo.push(c); } }
  return out;
}
export async function startServer(checkout, home) {
  const port = await freePort(); const base = path.join(home, "base"); const env = envFor(home);
  const cwd = path.join(checkout, "apps/server");
  const log = fs.openSync(path.join(home, "server.log"), "w");
  const child = spawn(process.execPath, ["src/bin.ts", "serve", "--base-dir", base, "--port", String(port), "--host", "127.0.0.1"], { cwd, env, stdio: ["ignore", log, log] });
  const origin = `http://127.0.0.1:${port}`;
  let ok = false;
  for (let i = 0; i < 600 && child.exitCode === null; i++) { try { if ((await fetch(origin + "/")).ok) { ok = true; break; } } catch {} await sleep(200); }
  if (!ok) throw new Error("server did not start");
  for (let i = 0; i < 300 && !fs.existsSync(path.join(base, "userdata/server-runtime.json")); i++) await sleep(100);
  const cli = async (args, okCodes = [0]) => {
    try { return (await run(process.execPath, ["src/bin.ts", ...args, "--base-dir", base], { cwd, env, maxBuffer: 1 << 26 })).stdout; }
    catch (e) { if (okCodes.includes(e.code)) return e.stdout; throw new Error(`cli ${args.slice(0, 2)} exit ${e.code}: ${(e.stderr || "").slice(-600)}`); }
  };
  const stop = async () => {
    const kids = descendants(child.pid);
    const done = new Promise((r) => child.exitCode !== null ? r() : child.once("exit", r));
    child.kill("SIGTERM"); await Promise.race([done, sleep(15000)]); if (child.exitCode === null) child.kill("SIGKILL");
    for (const k of kids) { try { process.kill(k, "SIGKILL"); } catch {} }
  };
  return { origin, port, cli, stop, pid: child.pid, base };
}
