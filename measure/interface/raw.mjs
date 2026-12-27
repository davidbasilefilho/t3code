// A minimal DevTools client that never enables the Runtime domain: with it on, V8 records a long detailed stack for every
// Error, and the app creates one per Effect.fn call, so a Playwright page costs more than a user's page.
import { spawn } from "node:child_process"; import fs from "node:fs"; import path from "node:path";
import { sleep, freePort, descendants } from "./lib.mjs";
export const GPU_ARGS = ["--use-angle=vulkan", "--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"];
export async function launch(exe, dir, extra = []) {
  const port = await freePort(); const child = spawn(exe, [`--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, "--no-first-run", "--window-size=1512,900", "--enable-precise-memory-info", "--hide-scrollbars", ...GPU_ARGS, ...extra, "about:blank"], { stdio: "ignore" });
  let v; for (let i = 0; i < 100; i++) { try { v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); break; } catch { await sleep(100); } }
  const connect = (url) => new Promise((ok, no) => { const ws = new WebSocket(url); let id = 0; const wait = new Map(); const on = {}; ws.onopen = () => ok({ send: (method, params = {}) => new Promise((r, j) => { const n = ++id; wait.set(n, [r, j, method]); ws.send(JSON.stringify({ id: n, method, params })); }), on: (m, f) => (on[m] ??= []).push(f), close: () => ws.close() }); ws.onerror = no;
    ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id) { const [r, j, method] = wait.get(m.id); wait.delete(m.id); m.error ? j(new Error(method + ": " + m.error.message)) : r(m.result); } else for (const f of on[m.method] ?? []) f(m.params); }; });
  const browser = await connect(v.webSocketDebuggerUrl); const t = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === "page"); const page = await connect(t.webSocketDebuggerUrl);
  const evaluate = async (expression) => { const r = await page.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  const until = async (expression, ms = 60000) => { const end = Date.now() + ms; for (;;) { try { const x = await evaluate(expression); if (x) return x; } catch {} if (Date.now() > end) throw new Error("timed out: " + expression.slice(0, 80)); await sleep(50); } };
  const close = async () => { const kids = descendants(child.pid); await browser.send("Browser.close").catch(() => {}); await sleep(300); for (const k of [child.pid, ...kids]) { try { process.kill(k, "SIGKILL"); } catch {} } };
  await page.send("Page.enable"); return { browser, page, evaluate, until, close, goto: (url) => page.send("Page.navigate", { url }) };
}
