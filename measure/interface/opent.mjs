// node open.mjs <checkout> <name>: reloads the long thread, profiles the load, and lists script bytes and how many ran.
import fs from "node:fs"; import path from "node:path"; import { execFileSync } from "node:child_process";
import { HERE, SEED, startServer, sleep, playwright } from "./lib.mjs";
const [checkout, name] = process.argv.slice(2); const { chromium } = playwright(checkout);
const { environmentId, ids } = JSON.parse(fs.readFileSync(path.join(SEED, "ids.json"), "utf8"));
const home = fs.mkdtempSync(path.join(HERE, "run-")); execFileSync("cp", ["-a", "--reflink=auto", path.join(SEED, "base"), path.join(home, "base")]);
const s = await startServer(checkout, home); let browser; const dir = path.join(HERE, "profiles", name); fs.mkdirSync(dir, { recursive: true });
try {
  const pair = /https?:\/\/\S+\/pair#token=\S+/.exec(await s.cli(["pair", "--label", "bench"]))[0];
  browser = await chromium.launch({ headless: true, args: ["--use-angle=vulkan", "--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan", "--ignore-gpu-blocklist"] });
  const ctx = await browser.newContext({ viewport: { width: 1512, height: 900 } }); const page = await ctx.newPage(); const cdp = await ctx.newCDPSession(page);
  await page.goto(pair); await page.waitForSelector("[data-sidebar-row]", { timeout: 60000 }); const url = `${s.origin}/${environmentId}/${ids.l1}`;
  await page.addInitScript(`(() => { const l = window.__l = {}; new MutationObserver(() => { if (!l.shell && document.querySelector("[data-sidebar-row]")) l.shell = performance.now(); if (!l.ready && document.querySelector("[data-timeline-row-id]")) l.ready = performance.now(); }).observe(document, { childList: true, subtree: true }); })()`);
  for (let i = 0; i < 6; i++) { await page.goto("about:blank"); await page.goto(url); await page.waitForSelector("[data-timeline-row-id]"); await sleep(1200); console.log("load", i, await page.evaluate("JSON.stringify({ fcp: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime), shell: Math.round(__l.shell), ready: Math.round(__l.ready) })")); }
  await page.goto("about:blank"); await browser.startTracing(page, { categories: ["devtools.timeline", "v8", "disabled-by-default-devtools.timeline", "loading", "blink.user_timing"] }); await page.goto(url); await page.waitForSelector("[data-timeline-row-id]"); await sleep(500);
  const ev = JSON.parse((await browser.stopTracing()).toString()).traceEvents; fs.writeFileSync(path.join(HERE, "trace-open.json"), JSON.stringify(ev));
  const main = ev.find((e) => e.name === "thread_name" && e.args.name === "CrRendererMain" && ev.some((x) => x.pid === e.pid && x.name === "EvaluateScript" || x.pid === e.pid && x.name === "v8.evaluateModule")); const nav = ev.filter((e) => e.name === "navigationStart" && e.pid === main.pid).at(-1).ts;
  for (const e of ev.filter((e) => e.pid === main.pid && e.tid === main.tid && e.ph === "X" && e.dur > 6000 && e.ts >= nav).sort((a, b) => a.ts - b.ts).slice(0, 70)) console.log(((e.ts - nav) / 1000).toFixed(0).padStart(5), (e.dur / 1000).toFixed(0).padStart(4), e.name, JSON.stringify(e.args?.data?.url ?? e.args?.fileName ?? e.args?.data?.functionName ?? "").split("/").pop().slice(0, 60));
} finally { await browser?.close(); await s.stop(); fs.rmSync(home, { recursive: true, force: true }); }
