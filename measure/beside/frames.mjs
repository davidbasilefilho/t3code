// STEPS file for beside.mjs with CARD=1: how the window answers while another program fills the graphics card.
// LOAD is the work per pixel of card-load.sh.
import fs from "node:fs"; import path from "node:path"; import { spawn } from "node:child_process";
const PROBE = `(()=>{ if (window.__m) return; const m = window.__m = { raf: [], ev: [], long: [], on: false }; let last = 0;
  const tick = (t) => { if (m.on && last) m.raf.push(t - last); last = t; requestAnimationFrame(tick); }; requestAnimationFrame(tick);
  new PerformanceObserver((l) => { if (m.on) for (const e of l.getEntries()) m.ev.push([e.name, e.duration, e.processingEnd - e.startTime]); }).observe({ type: "event", durationThreshold: 16 });
  new PerformanceObserver((l) => { if (m.on) for (const e of l.getEntries()) m.long.push(e.duration); }).observe({ type: "longtask" }); })()`;
const at = (a, p) => { const s = a.toSorted((x, y) => x - y); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))] * 10) / 10 : null; };
const cardBusy = () => { for (const d of fs.readdirSync("/sys/class/drm")) { try { return Number(fs.readFileSync(`/sys/class/drm/${d}/device/gpu_busy_percent`, "utf8")); } catch {} } return null; };
export default async ({ page, sleep, env, home }) => {
  const js = async (expression) => (await page("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.value, result = [];
  await sleep(8000); await js(PROBE);
  const part = async (name, load, act) => {
    const busy = []; await js("Object.assign(__m,{raf:[],ev:[],long:[],on:true})"); const t = Date.now(); for (let i = 0; Date.now() - t < 10000; i++) { await act(i); if (i % 10 === 0) busy.push(cardBusy()); }
    await sleep(600); const m = await js("__m.on=false,JSON.stringify(__m)").then(JSON.parse), keys = m.ev.filter((e) => /keydown|wheel|pointerdown/.test(e[0]));
    result.push({ part: name, load, cardBusy: at(busy, 0.5), frames: m.raf.length, frameP50: at(m.raf, 0.5), frameP95: at(m.raf, 0.95), frameMax: at(m.raf, 1), over50ms: m.raf.filter((x) => x > 50).length, slowInputs: keys.length, inputP50: at(keys.map((e) => e[1]), 0.5), inputP95: at(keys.map((e) => e[1]), 0.95), scriptP95: at(keys.map((e) => e[2]), 0.95), longTasks: m.long.length }); };
  const box = JSON.parse(await js(`JSON.stringify((()=>{const e=[...document.querySelectorAll("[contenteditable=true],textarea")].at(-1)?.getBoundingClientRect();return e?[e.x+e.width/2,e.y+e.height/2]:null})())`)); if (!box) throw new Error("no composer on the page");
  const round = async (load) => {
    await part("scroll", load, async (i) => { await page("Input.dispatchMouseEvent", { type: "mouseWheel", x: box[0], y: box[1] - 350, deltaX: 0, deltaY: i % 80 < 40 ? -160 : 160 }); await sleep(8); });
    for (const type of ["mousePressed", "mouseReleased"]) await page("Input.dispatchMouseEvent", { type, x: box[0], y: box[1], button: "left", clickCount: 1 });
    await part("type", load, async (i) => { const text = "abcde "[i % 6]; await page("Input.dispatchKeyEvent", { type: "keyDown", text, key: text }); await page("Input.dispatchKeyEvent", { type: "keyUp", key: text }); await sleep(50); });
  };
  await round(0);
  const dir = path.join(home, "load"); fs.mkdirSync(dir, { recursive: true });
  const load = spawn(path.join(import.meta.dirname, "card-load.sh"), [dir, process.env.LOAD ?? "1500"], { env, stdio: "ignore" });
  try { await sleep(5000); await round(1); } finally { load.kill("SIGTERM"); await sleep(1000); }
  fs.writeFileSync(process.env.FRAMES, JSON.stringify(result, null, 1));
};
