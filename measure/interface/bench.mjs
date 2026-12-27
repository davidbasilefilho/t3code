// node bench.mjs <serverCheckout> <out.json> <rounds> <name=dist> [name=dist...]  [env PROFILE=1 PHASES=idle,bg,... WINDOW=10]
// Runs the same streaming workload on each web build in turn (order reversed every round).
import fs from "node:fs"; import path from "node:path"; import { execFileSync } from "node:child_process";
import { HERE, SEED, startServer, sleep, playwright } from "./lib.mjs";
const [checkout, out, rounds, ...sides] = process.argv.slice(2);
const { chromium } = playwright(checkout);
const { environmentId, ids } = JSON.parse(fs.readFileSync(path.join(SEED, "ids.json"), "utf8"));
const WINDOW = Number(process.env.WINDOW ?? 10); const PROFILE = process.env.PROFILE === "1";
const PHASES = (process.env.PHASES ?? "idle,bg,fg,type,switch,bytes").split(",");
const STREAMS = (process.env.STREAMS ?? "l1,l2,l3,s1").split(",");
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null; };
const r1 = (x) => Math.round(x * 10) / 10;

async function once(dist, label, profileDir) {
  const home = fs.mkdtempSync(path.join(HERE, "run-")); 
  execFileSync("cp", ["-a", "--reflink=auto", path.join(SEED, "base"), path.join(home, "base")]);
  const served = path.join(checkout, "apps/web/dist");
  if (path.resolve(dist) !== served) { fs.rmSync(served, { recursive: true, force: true }); execFileSync("cp", ["-a", "--reflink=auto", dist, served]); }
  const s = await startServer(checkout, home); let browser;
  const res = {};
  try {
    const pair = /https?:\/\/\S+\/pair#token=\S+/.exec(await s.cli(["pair", "--label", "bench"]))[0];
    const args = ["--enable-precise-memory-info", ...(process.env.GPU === "1" ? ["--use-angle=vulkan", "--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"] : ["--enable-gpu-rasterization"])];
    browser = await chromium.launch({ headless: true, args });
    const ctx = await browser.newContext({ viewport: { width: 1512, height: 900 }, deviceScaleFactor: 1, reducedMotion: process.env.MOTION ?? "no-preference" });
    const page = await ctx.newPage(); const bcdp = await browser.newBrowserCDPSession(); const cdp = await ctx.newCDPSession(page);
    page.on("pageerror", (e) => console.error("pageerror", String(e).slice(0, 200)));
    await page.goto(pair); await page.waitForSelector("[data-sidebar-row]", { timeout: 90000 });
    const url = (n) => `${s.origin}/${environmentId}/${ids[n]}`;
    const t0 = Date.now(); await page.goto(url("l1")); await page.waitForSelector("[data-timeline-row-id]", { timeout: 60000 }); 
    res["open.longMs"] = Date.now() - t0;
    await cdp.send("Performance.enable");
    await page.evaluate(`(() => { const b = window.__b = { ev: [], loaf: [] };
      new PerformanceObserver((l) => { for (const e of l.getEntries()) b.ev.push([e.name, e.startTime, e.duration, e.interactionId ?? 0]); }).observe({ type: "event", durationThreshold: 16 });
      new PerformanceObserver((l) => { for (const e of l.getEntries()) b.loaf.push([e.startTime, e.duration]); }).observe({ type: "long-animation-frame" });
      addEventListener("click", (e) => { b.click = e.timeStamp; }, true); })()`);
    const cpu = async () => { const { processInfo } = await bcdp.send("SystemInfo.getProcessInfo"); const o = {}; for (const p of processInfo) o[p.type] = (o[p.type] ?? 0) + p.cpuTime; return o; };
    const threads = async () => { const o = {}; for (const p of (await bcdp.send("SystemInfo.getProcessInfo")).processInfo) if (p.type === "renderer" || p.type === "GPU") for (const t of fs.readdirSync(`/proc/${p.id}/task`)) { try { const x = fs.readFileSync(`/proc/${p.id}/task/${t}/schedstat`, "utf8").split(" ")[0]; const c = p.type[0] + ":" + fs.readFileSync(`/proc/${p.id}/task/${t}/comm`, "utf8").trim(); o[c] = (o[c] ?? 0) + Number(x) / 1e6; } catch {} } return o; };
    const perf = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
    const row = (n) => page.locator(`[data-sidebar-row="${environmentId}:${ids[n]}"]`).first();
    const open = async (n) => {
      for (const shelf of ["shelf:working", "shelf:settled"]) { if (await row(n).count()) break; const x = page.locator(`[data-sidebar-row="${shelf}"]`); if (await x.count()) { await x.first().click(); await sleep(600); } }
      await row(n).scrollIntoViewIfNeeded(); await row(n).click({ position: { x: 60, y: 12 } });
    };
    const windowOf = async (name, seconds = WINDOW) => {
      await page.evaluate("__b.loaf.length = 0; __b.frames = 0");
      if (PROFILE) { await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 200 }); await cdp.send("Profiler.start"); }
      const h0 = await threads(), c0 = await cpu(), p0 = await perf(), t = performance.now(); await sleep(seconds * 1000);
      const c1 = await cpu(), p1 = await perf(), h1 = await threads(), sec = (performance.now() - t) / 1000;
      if (PROFILE) { const { profile } = await cdp.send("Profiler.stop"); fs.writeFileSync(path.join(profileDir, `${name}.cpuprofile`), JSON.stringify(profile)); }
      const pct = (a, b) => r1(((b - a) / sec) * 100);
      res[`${name}.rendererCpu%`] = pct(c0.renderer, c1.renderer); res[`${name}.gpuCpu%`] = pct(c0.GPU ?? 0, c1.GPU ?? 0); res[`${name}.browserCpu%`] = pct(c0.browser, c1.browser);
      for (const [k, n] of [["TaskDuration", "main%"], ["ScriptDuration", "script%"], ["RecalcStyleDuration", "style%"], ["LayoutDuration", "layout%"]]) res[`${name}.${n}`] = pct(p0[k], p1[k]);
      if (process.env.THREADS) console.log(name, "ms/s by thread:", Object.entries(h1).map(([k, v]) => [k, (v - (h0[k] ?? 0)) / sec]).filter((e) => e[1] > 0.3).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(", "));
      const { loaf, frames } = await page.evaluate("(__b.on = false, { loaf: __b.loaf, frames: __b.frames })");
      res[`${name}.loafMs/s`] = r1(loaf.reduce((a, e) => a + e[1], 0) / sec);
    };
    const traced = async (name) => { const reqs = {}; const on = (r) => { const k = r.method() + " " + new URL(r.url()).pathname; reqs[k] = (reqs[k] ?? 0) + 1; }; page.on("request", on);
      await browser.startTracing(page, { categories: ["devtools.timeline", "v8", "disabled-by-default-v8.gc", "toplevel", "disabled-by-default-devtools.timeline", "cc", "viz", "IndexedDB", "base"] }); await sleep(8000);
      const ev = JSON.parse((await browser.stopTracing()).toString()).traceEvents; page.off("request", on); fs.writeFileSync(path.join(HERE, `trace-${name}.json`), JSON.stringify(ev)); console.log(name, "requests", JSON.stringify(reqs)); };
    const anims = async (name) => { const n = {}; for (let i = 0; i < 40; i++) { const l = await page.evaluate(`document.getAnimations().filter((a) => a.playState === "running").map((a) => (a.animationName ?? a.transitionProperty ?? "js") + "@" + String(a.effect.target.getAttribute("class")).slice(0, 60))`); for (const k of l) n[k] = (n[k] ?? 0) + 1; await sleep(200); } console.log(name, "animations seen in 40 samples:", Object.entries(n).sort((a, b) => b[1] - a[1]).slice(0, 14)); };
    const heap = async (name) => { await cdp.send("HeapProfiler.collectGarbage"); await cdp.send("HeapProfiler.collectGarbage"); const p = await perf(); res[`${name}.heapMB`] = r1(p.JSHeapUsedSize / 1e6); res[`${name}.nodes`] = p.Nodes; };
    await sleep(4000);
    if (PHASES.includes("idle")) { await windowOf("idle"); await heap("idle"); }
    for (const n of STREAMS) await s.cli(["thread", "send", ids[n], process.env.PROMPT ?? "STREAM", "--json"]);
    await sleep(3000);
    if (PHASES.includes("bg")) { await open("hub"); await sleep(3000); await windowOf("bg"); if (process.env.TRACE) await traced("bg"); if (process.env.ANIMS) await anims("bg"); }
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + "-bg.png" });
    await open("l1"); await sleep(4000);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + "-fg.png" });
    if (process.env.CSS) { await page.addStyleTag({ content: process.env.CSS }); await sleep(500); }
    if (PHASES.includes("fg")) { await windowOf("fg"); if (process.env.TRACE) await traced("fg"); if (process.env.ANIMS) await anims("fg"); }
    if (PHASES.includes("type")) {
      await page.locator('.ProseMirror[contenteditable="true"]').first().click(); await sleep(300);
      await page.evaluate("__b.ev.length = 0; __b.loaf.length = 0"); if (PROFILE) await cdp.send("Profiler.start");
      const text = "please check the helpers and compare the results with before "; const c0 = await cpu();
      for (const ch of text + text) { await page.keyboard.press(ch === " " ? "Space" : ch); await sleep(90); }
      const c1 = await cpu(); await sleep(300);
      if (PROFILE) { const { profile } = await cdp.send("Profiler.stop"); fs.writeFileSync(path.join(profileDir, `type.cpuprofile`), JSON.stringify(profile)); }
      const ev = await page.evaluate("__b.ev.filter((e) => e[0] === 'keydown').map((e) => e[2])"); const n = text.length * 2; const all = [...ev, ...Array(Math.max(0, n - ev.length)).fill(8)];
      res["type.keyMeanMs"] = r1(all.reduce((a, b) => a + b, 0) / all.length); res["type.keyP90Ms"] = q(all, 0.9); res["type.rendererCpuMs"] = Math.round((c1.renderer - c0.renderer) * 1000);
      await page.keyboard.press("ControlOrMeta+a"); await page.keyboard.press("Backspace"); await sleep(300);
    }
    if (PHASES.includes("switch")) {
      const paint = [], loafs = []; if (PROFILE) await cdp.send("Profiler.start"); const c0 = await cpu();
      for (const n of ["l2", "l3", "l1", "l2", "l3", "l1", "l2", "l3", "l1", "hub", "l1", "hub", "l1"]) {
        await page.evaluate("__b.ev.length = 0; __b.loaf.length = 0; __b.click = null"); await open(n); await sleep(1200);
        const r = await page.evaluate("({ ev: __b.ev.filter((e) => e[0] === 'click').map((e) => e[2]), loaf: __b.loaf.filter((e) => e[0] + e[1] > __b.click).reduce((a, e) => a + e[1], 0) })");
        paint.push(r.ev[0] ?? 8); loafs.push(r.loaf);
      }
      const c1 = await cpu(); if (PROFILE) { const { profile } = await cdp.send("Profiler.stop"); fs.writeFileSync(path.join(profileDir, `switch.cpuprofile`), JSON.stringify(profile)); }
      res["switch.firstPaintMs"] = med(paint.slice(0, 3)); res["switch.againPaintMs"] = med(paint.slice(3)); res["switch.loafMs"] = Math.round(med(loafs)); res["switch.rendererCpuMs"] = Math.round((c1.renderer - c0.renderer) * 1000);
    }
    if (PHASES.includes("bytes")) {
      let bytes = 0, frames = 0, sent = 0; await cdp.send("Network.enable");
      const kinds = {};
      cdp.on("Network.webSocketFrameReceived", ({ response }) => { frames++; bytes += response.payloadData.length; if (process.env.KINDS) for (const line of response.payloadData.split("\n")) { for (const m of line.matchAll(/"(?:type|_tag|kind)":"([^"]+)"/g)) { kinds[m[1]] ??= [0, 0]; kinds[m[1]][0]++; kinds[m[1]][1] += line.length; } if (process.env.FRAMES) fs.appendFileSync(process.env.FRAMES, line + "\n"); } });
      cdp.on("Network.webSocketFrameSent", ({ response }) => { sent += response.payloadData.length; });
      for (const [n, name] of [["hub", "bg"], ["l1", "fg"]]) { await open(n); await sleep(2500); bytes = frames = sent = 0; await sleep(WINDOW * 1000); res[`${name}.wsKB/s`] = r1(bytes / 1024 / WINDOW); res[`${name}.wsFrames/s`] = r1(frames / WINDOW); res[`${name}.wsSentKB/s`] = r1(sent / 1024 / WINDOW); }
      if (process.env.KINDS) console.log(Object.entries(kinds).sort((a, b) => b[1][1] - a[1][1]).slice(0, 25));
      await cdp.send("Network.disable");
    }
    await heap("end");
    res["loadavg"] = r1(Number(fs.readFileSync("/proc/loadavg", "utf8").split(" ")[0]));
  } finally { await browser?.close().catch(() => {}); await s.stop(); fs.rmSync(home, { recursive: true, force: true }); }
  return res;
}
const all = fs.existsSync(out) && process.env.APPEND ? JSON.parse(fs.readFileSync(out, "utf8")) : {};
for (let i = 0; i < Number(rounds); i++) {
  for (const side of i % 2 ? [...sides].reverse() : sides) {
    const [name, dist] = side.split("="); const profileDir = path.join(HERE, "profiles", name); if (PROFILE) fs.mkdirSync(profileDir, { recursive: true });
    const r = await once(path.resolve(dist), name, profileDir); (all[name] ??= []).push(r); fs.writeFileSync(out, JSON.stringify(all, null, 1)); console.log(`${name} round ${i + 1} done`, JSON.stringify(r).slice(0, 700));
  }
}
const names = Object.keys(all); const keys = Object.keys(all[names[0]][0]);
console.log(["metric", ...names.map((n) => `${n} median [all]`)].join(" | "));
for (const k of keys) console.log([k, ...names.map((n) => { const v = all[n].map((r) => r[k]); return `${med(v)} [${v.join(" ")}]`; })].join(" | "));
