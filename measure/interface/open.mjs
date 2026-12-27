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
  await page.goto("about:blank"); await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 100 }); await cdp.send("Profiler.start"); await page.goto(url); await page.waitForSelector("[data-timeline-row-id]"); await sleep(1200);
  fs.writeFileSync(path.join(dir, "open.cpuprofile"), JSON.stringify((await cdp.send("Profiler.stop")).profile));
  await page.goto("about:blank"); await cdp.send("Profiler.startPreciseCoverage", { callCount: false, detailed: true }); await page.goto(url); await page.waitForSelector("[data-timeline-row-id]"); await sleep(2000);
  const { result } = await cdp.send("Profiler.takePreciseCoverage"); const rows = [];
  for (const f of result) { if (!f.url.includes("/assets/")) continue; const file = f.url.split("/").pop(); const len = fs.statSync(path.join(checkout, "apps/web/dist/assets", file)).size; const used = new Uint8Array(len); for (const fn of f.functions) for (const r of fn.ranges) used.fill(r.count ? 1 : 0, r.startOffset, r.endOffset); rows.push([file, len, used.reduce((a, b) => a + b, 0)]); }
  fs.writeFileSync(path.join(dir, "coverage.json"), JSON.stringify(rows)); rows.sort((a, b) => b[1] - a[1]); const t = rows.reduce((a, r) => [a[0] + r[1], a[1] + r[2]], [0, 0]); console.log("scripts", rows.length, "KiB", Math.round(t[0] / 1024), "ran KiB", Math.round(t[1] / 1024)); for (const r of rows.slice(0, 32)) console.log(r[0].padEnd(50), Math.round(r[1] / 1024), Math.round(r[2] / 1024));
} finally { await browser?.close(); await s.stop(); fs.rmSync(home, { recursive: true, force: true }); }
