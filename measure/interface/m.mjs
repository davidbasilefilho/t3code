// node m.mjs <serverCheckout> <out.json> <rounds> <name=dist>...   PHASES=open,palette,ui,idle,bg,fg,type,typeidle,switch,bytes  PROFILE=1 WINDOW=10
// Everything through raw.mjs (no Runtime domain). CPU is thread time from schedstat; sides alternate, order reversed every round.
import fs from "node:fs"; import path from "node:path"; import { execFileSync, spawn } from "node:child_process"; import readline from "node:readline";
import { HERE, SEED, startServer, sleep } from "./lib.mjs"; import { launch } from "./raw.mjs";
const [checkout, out, rounds, ...sides] = process.argv.slice(2);
const exe = fs.globSync(process.env.HOME + "/.cache/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell").at(-1);
const { environmentId, ids } = JSON.parse(fs.readFileSync(path.join(SEED, "ids.json"), "utf8"));
const WINDOW = Number(process.env.WINDOW ?? 10), PROFILE = process.env.PROFILE === "1", REP = Number(process.env.REP ?? 6);
const PHASES = (process.env.PHASES ?? "open,palette,ui,idle,bg,fg,type,switch,bytes").split(",");
const has = (p) => PHASES.includes(p);
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const r1 = (x) => Math.round(x * 10) / 10;
async function once(dist, profileDir) {
  const home = fs.mkdtempSync(path.join(HERE, "run-")); execFileSync("cp", ["-a", "--reflink=auto", path.join(SEED, "base"), path.join(home, "base")]);
  const served = path.join(checkout, "apps/web/dist");
  if (path.resolve(dist) !== served) { fs.rmSync(served, { recursive: true, force: true }); execFileSync("cp", ["-a", "--reflink=auto", dist, served]); }
  const s = await startServer(checkout, home); let b, counterKill; const res = {};
  try {
    const pair = /https?:\/\/\S+\/pair#token=\S+/.exec(await s.cli(["pair", "--label", "bench"]))[0];
    b = await launch(exe, path.join(home, "chrome"), process.env.FLAGS?.split(" ") ?? []); await b.goto(pair); await b.until(`!!document.querySelector("[data-sidebar-row]")`);
    const url = (n) => `${s.origin}/${environmentId}/${ids[n]}`;
    const watch = `(() => { const l = window.__l = {}; new MutationObserver(() => { if (!l.shell && document.querySelector("[data-sidebar-row]")) l.shell = performance.now(); if (!l.ready && document.querySelector("[data-timeline-row-id]")) l.ready = performance.now(); }).observe(document, { childList: true, subtree: true }); })();`;
    await b.page.send("Page.addScriptToEvaluateOnNewDocument", { source: watch });
    await b.page.send("Performance.enable");
    const pids = async () => (await b.browser.send("SystemInfo.getProcessInfo")).processInfo;
    const cpu = async () => { const o = { main: 0, renderer: 0, gpu: 0, compositor: 0 }; for (const p of await pids()) if (p.type === "renderer" || p.type === "GPU") for (const t of fs.readdirSync(`/proc/${p.id}/task`)) { try { const x = Number(fs.readFileSync(`/proc/${p.id}/task/${t}/schedstat`, "utf8").split(" ")[0]) / 1e6; const c = fs.readFileSync(`/proc/${p.id}/task/${t}/comm`, "utf8").trim(); if (p.type === "GPU") o.gpu += x; else { o.renderer += x; if (Number(t) === p.id) o.main += x; else if (c === "Compositor") o.compositor += x; } } catch {} } return o; };
    // User-space instructions (millions), which a busy machine hardly changes, unlike time.
    let counter; const insns = async () => { const ps = (await pids()).filter((p) => p.type === "renderer" || p.type === "GPU"); const k = ps.map((p) => p.id).join(); if (counter?.k !== k) { counter?.p.kill(); const p = spawn(path.join(HERE, "insn"), ps.map((x) => String(x.id)), { stdio: ["pipe", "pipe", "inherit"] }); const lines = readline.createInterface({ input: p.stdout })[Symbol.asyncIterator](); await lines.next(); counter = { k, p, lines }; counterKill = () => p.kill(); } counter.p.stdin.write("\n"); const v = (await counter.lines.next()).value.trim().split(/\s+/).map(Number); const o = { main: 0, renderer: 0, gpu: 0 }; ps.forEach((p, i) => { if (p.type === "GPU") o.gpu += v[i * 3 + 2]; else { o.main += v[i * 3 + 1]; o.renderer += v[i * 3 + 2]; } }); return o; };
    const perf = async () => Object.fromEntries((await b.page.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
    const measure = async (name, act, per = 1, profile = PROFILE) => {
      await b.evaluate("__b.ev.length = 0; __b.loaf.length = 0; 1");
      if (profile) { await b.page.send("Profiler.enable"); await b.page.send("Profiler.setSamplingInterval", { interval: 200 }); await b.page.send("Profiler.start"); }
      const i0 = await insns(), c0 = await cpu(), p0 = await perf(); await act(); const c1 = await cpu(), p1 = await perf(), i1 = await insns();
      for (const k of ["main", "renderer", "gpu"]) res[`${name}.${k}Mi`] = r1((i1[k] - i0[k]) / per);
      if (profile) { const { profile: p } = await b.page.send("Profiler.stop"); fs.writeFileSync(path.join(profileDir, `${name}.cpuprofile`), JSON.stringify(p)); await b.page.send("Profiler.disable"); }
      for (const k of ["main", "renderer", "gpu"]) res[`${name}.${k}Ms`] = r1((c1[k] - c0[k]) / per);
      for (const [k, n] of [["ScriptDuration", "script"], ["RecalcStyleDuration", "style"], ["LayoutDuration", "layout"]]) res[`${name}.${n}Ms`] = r1((p1[k] - p0[k]) * 1000 / per);
      const { ev, loaf } = await b.evaluate("({ ev: __b.ev, loaf: __b.loaf })");
      res[`${name}.loafMs`] = r1(loaf.reduce((a, e) => a + e[1], 0) / per); return { ev, loaf };
    };
    const observers = () => b.evaluate(`(() => { const b = window.__b = { ev: [], loaf: [] };
      new PerformanceObserver((l) => { for (const e of l.getEntries()) b.ev.push([e.name, e.startTime, e.duration]); }).observe({ type: "event", durationThreshold: 16 });
      new PerformanceObserver((l) => { for (const e of l.getEntries()) b.loaf.push([e.startTime, e.duration]); }).observe({ type: "long-animation-frame" }); return 1; })()`);
    const key = async (k, mods = 0) => { const text = k.length === 1 && !mods ? k : undefined; const code = k.length === 1 ? (k === " " ? "Space" : "Key" + k.toUpperCase()) : k; const vk = k.length === 1 ? k.toUpperCase().charCodeAt(0) : { Escape: 27, Backspace: 8, Enter: 13, ArrowDown: 40, Tab: 9 }[k]; const e = { key: k, code, windowsVirtualKeyCode: vk, modifiers: mods }; await b.page.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...e, ...(text ? { text } : {}) }); await b.page.send("Input.dispatchKeyEvent", { type: "keyUp", ...e }); };
    const click = async (expr) => { const p = await b.evaluate(`(() => { const e = ${expr}; if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.x + Math.min(60, r.width / 2), y: r.y + Math.min(12, r.height / 2) }; })()`); if (!p) throw new Error("nothing to click: " + expr.slice(0, 90)); await b.page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p }); await b.page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...p, button: "left", clickCount: 1 }); await b.page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...p, button: "left", clickCount: 1 }); };
    const row = (n) => `document.querySelector('[data-sidebar-row="${environmentId}:${ids[n]}"]')`;
    const openThread = async (n) => { for (const shelf of ["shelf:working", "shelf:settled"]) { if (await b.evaluate(`!!${row(n)}`)) break; if (await b.evaluate(`!!document.querySelector('[data-sidebar-row="${shelf}"]')`)) { await click(`document.querySelector('[data-sidebar-row="${shelf}"]')`); await sleep(500); } } await click(row(n)); };
    const shot = async (n) => { if (!process.env.SHOT) return; const { data } = await b.page.send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(`${process.env.SHOT}-${n}.png`, Buffer.from(data, "base64")); };
    const ctx = { b, res, measure, key, click, openThread, sleep, shot, s, ids, environmentId, url, cpu, perf, REP, r1, med, row, observers, profileDir };
    if (has("open")) {
      const shell = [], ready = [], main = [], mi = []; await b.goto(url("l1")); await b.until("!!window.__l?.ready"); await sleep(1500); const n = REP + 1;
      for (let i = 0; i < n; i++) { await sleep(200); const i0 = await insns(), c0 = await cpu(); if (PROFILE && i === n - 1) { await b.page.send("Profiler.enable"); await b.page.send("Profiler.setSamplingInterval", { interval: 200 }); await b.page.send("Profiler.start"); } await b.evaluate("window.__l = null; 1"); await b.page.send("Page.reload"); await b.until("!!window.__l?.ready"); await sleep(1200); if (PROFILE && i === n - 1) { const { profile } = await b.page.send("Profiler.stop"); fs.writeFileSync(path.join(profileDir, "open.cpuprofile"), JSON.stringify(profile)); await b.page.send("Profiler.disable"); }
        const c1 = await cpu(); const l = await b.evaluate("({ shell: __l.shell, ready: __l.ready })"); if (i) { shell.push(l.shell); ready.push(l.ready); main.push(c1.main - c0.main); mi.push((await insns()).main - i0.main); } }
      res["open.shellMs"] = r1(med(shell)); res["open.readyMs"] = r1(med(ready)); res["open.mainMs"] = r1(med(main)); res["open.mainMi"] = r1(med(mi));
    }
    await b.goto(url("l1")); await b.until("!!window.__l?.ready"); await sleep(3000); await observers();
    if (has("palette")) {
      await key("k", 2); await sleep(900); await shot("palette"); await key("Escape"); await sleep(600);
      const opens = REP; const o = await measure("palOpen", async () => { for (let i = 0; i < opens; i++) { await key("k", 2); await sleep(700); await key("Escape"); await sleep(400); } }, opens); for (const [n, i] of [["openKeyMs", 0], ["closeKeyMs", 1]]) res[`palOpen.${n}`] = r1(med(o.ev.filter((e) => e[0] === "keydown").filter((_, k) => k % 2 === i).map((e) => e[2])));
      const words = ["bench", "settings", "side", "theme", "new thread"].slice(0, Math.max(2, Math.min(5, REP))); const keys = words.join("").length;
      const warm = async (w) => { await key("k", 2); await sleep(600); for (const ch of w) { await key(ch); await sleep(130); } if (w === "bench") await shot("palette-bench"); await sleep(200); await key("Escape"); await sleep(400); };
      await warm("bench"); await warm("theme");
      let ev = []; await key("k", 2); await sleep(700);
      const got = await measure("palKeys", async () => { for (const w of words) { for (const ch of w) { await key(ch); await sleep(130); } await key("a", 2); await key("Backspace"); await sleep(250); } }, keys);
      ev = got.ev.filter((e) => e[0] === "keydown").map((e) => e[2]); res["palKeys.slow16"] = r1(ev.length / keys); res["palKeys.eventMeanMs"] = r1([...ev, ...Array(Math.max(0, keys - ev.length)).fill(8)].reduce((a, x) => a + x, 0) / Math.max(keys, ev.length));
      await key("Escape"); await sleep(500);
    }
    if (has("typeidle") || has("type")) ctx.type = async (name) => {
      await click(`document.querySelector('.ProseMirror[contenteditable="true"]')`); await sleep(300); const text = "please check the helpers and compare the results with before "; const n = text.length * 2;
      const { ev } = await measure(name, async () => { for (const ch of text + text) { await key(ch); await sleep(70); } }, n); const e = ev.filter((x) => x[0] === "keydown").map((x) => x[2]);
      res[`${name}.eventMeanMs`] = r1([...e, ...Array(Math.max(0, n - e.length)).fill(8)].reduce((a, x) => a + x, 0) / n); await key("a", 2); await key("Backspace"); await sleep(400);
    };
    if (has("typeidle")) await ctx.type("typeidle");
    if (has("idle")) await measure("idle", () => sleep(WINDOW * 1000), WINDOW);
    for (const x of (process.env.EXTRA ?? "").split(",").filter(Boolean)) await (await import(path.join(HERE, x))).default(ctx);
    if (["bg", "fg", "type", "switch", "bytes"].some(has)) {
      for (const n of (process.env.STREAMS ?? "l1,l2,l3,s1").split(",")) await s.cli(["thread", "send", ids[n], process.env.PROMPT ?? "STREAM", "--json"]);
      await sleep(4000);
      if (has("bg")) { await openThread("hub"); await sleep(3000); await measure("bg", () => sleep(WINDOW * 1000), WINDOW); }
      await openThread("l1"); await sleep(4000); await shot("fg");
      if (has("fg")) await measure("fg", () => sleep(WINDOW * 1000), WINDOW);
      if (has("type")) await ctx.type("type");
      if (has("switch")) { const seq = ["l2", "l3", "l1", "l2", "l3", "l1", "hub", "l1", "hub", "l1", "l2", "l3"]; const { ev } = await measure("switch", async () => { for (const n of seq) { await openThread(n); await sleep(900); } }, seq.length); const c = ev.filter((e) => e[0] === "click").map((e) => e[2]); res["switch.clickMeanMs"] = r1(c.reduce((a, x) => a + x, 0) / Math.max(1, c.length)); res["switch.clickMaxMs"] = Math.max(0, ...c); }
      if (has("bytes")) {
        let bytes = 0, frames = 0, sent = 0; const kinds = {}; await b.page.send("Network.enable");
        b.page.on("Network.webSocketFrameReceived", ({ response }) => { frames++; bytes += response.payloadData.length; if (process.env.FRAMES) fs.appendFileSync(process.env.FRAMES, response.payloadData + "\n"); });
        b.page.on("Network.webSocketFrameSent", ({ response }) => { sent += response.payloadData.length; });
        for (const [n, name] of [["hub", "bg"], ["l1", "fg"]]) { await openThread(n); await sleep(2500); bytes = frames = sent = 0; await sleep(WINDOW * 1000); res[`${name}.wsKBs`] = r1(bytes / 1024 / WINDOW); res[`${name}.wsFramesS`] = r1(frames / WINDOW); res[`${name}.wsSentKBs`] = r1(sent / 1024 / WINDOW); }
        await b.page.send("Network.disable");
      }
    }
    await b.page.send("HeapProfiler.collectGarbage"); res["heapMB"] = r1((await perf()).JSHeapUsedSize / 1e6);
    res["loadavg"] = r1(Number(fs.readFileSync("/proc/loadavg", "utf8").split(" ")[0]));
  } finally { counterKill?.(); await b?.close(); await s.stop(); fs.rmSync(home, { recursive: true, force: true }); }
  return res;
}
const all = {};
for (let i = 0; i < Number(rounds); i++) for (const side of i % 2 ? [...sides].reverse() : sides) {
  const [name, dist] = side.split("="); const profileDir = path.join(HERE, "profiles", name); fs.mkdirSync(profileDir, { recursive: true });
  const r = await once(path.resolve(dist), profileDir); (all[name] ??= []).push(r); fs.writeFileSync(out, JSON.stringify(all, null, 1)); console.log(`${name} round ${i + 1} done load ${r.loadavg}`);
}
const names = Object.keys(all);
for (const k of Object.keys(all[names[0]][0])) console.log([k.padEnd(20), ...names.map((n) => { const v = all[n].map((r) => r[k]); return `${n} ${med(v)} [${v.join(" ")}]`; })].join(" | "));
