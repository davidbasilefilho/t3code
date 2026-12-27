// node ui.mjs <checkout> <name> [GPU=1]: per interaction, main-thread time by kind (trace) and CPU of each process.
import fs from "node:fs"; import path from "node:path"; import { execFileSync } from "node:child_process";
import { HERE, SEED, startServer, sleep, playwright } from "./lib.mjs";
const [checkout, name] = process.argv.slice(2); const { chromium } = playwright(checkout);
const { environmentId, ids } = JSON.parse(fs.readFileSync(path.join(SEED, "ids.json"), "utf8"));
const home = fs.mkdtempSync(path.join(HERE, "run-")); execFileSync("cp", ["-a", "--reflink=auto", path.join(SEED, "base"), path.join(home, "base")]);
const s = await startServer(checkout, home); let browser; const dir = path.join(HERE, "profiles", name); fs.mkdirSync(dir, { recursive: true });
try {
  const pair = /https?:\/\/\S+\/pair#token=\S+/.exec(await s.cli(["pair", "--label", "bench"]))[0];
  const gpu = process.env.GPU === "1";
  browser = await chromium.launch({ headless: true, args: gpu ? ["--use-angle=vulkan", "--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"] : ["--enable-gpu-rasterization"] });
  const page = await (await browser.newContext({ viewport: { width: 1512, height: 900 } })).newPage(); const cdp = await page.context().newCDPSession(page); const b = await browser.newBrowserCDPSession();
  const info = await b.send("SystemInfo.getInfo"); console.log("gpu:", info.gpu.auxAttributes?.glRenderer, JSON.stringify(info.gpu.featureStatus?.gpu_compositing), info.gpu.featureStatus?.rasterization);
  await page.goto(pair); await page.waitForSelector("[data-sidebar-row]", { timeout: 60000 }); await page.goto(`${s.origin}/${environmentId}/${ids.hub}`); await page.waitForSelector("[data-timeline-row-id]"); await sleep(1500);
  const cpu = async () => { const o = {}; for (const p of (await b.send("SystemInfo.getProcessInfo")).processInfo) o[p.type] = (o[p.type] ?? 0) + p.cpuTime; return o; };
  const step = async (label, act, wait) => {
    await browser.startTracing(page, { categories: ["devtools.timeline", "disabled-by-default-devtools.timeline.stack", "blink.user_timing"] }); const c0 = await cpu(); await act(); await sleep(wait); const c1 = await cpu();
    const ev = JSON.parse((await browser.stopTracing()).toString()).traceEvents; const sum = {}; const n = {};
    for (const e of ev) if (e.ph === "X" && e.dur) { sum[e.name] = (sum[e.name] ?? 0) + e.dur / 1000; n[e.name] = (n[e.name] ?? 0) + 1; }
    console.log(label.padEnd(9), Object.keys(c1).map((k) => `${k} ${Math.round((c1[k] - (c0[k] ?? 0)) * 1000)}ms`).join(" "), "|", Object.entries(sum).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${k} ${v.toFixed(0)}/${n[k]}`).join(", "));
  };
  const key = (k) => () => page.keyboard.press(k);
  await key("Control+k")(); await sleep(700); await key("Escape")(); await sleep(500);
  await step("open", key("Control+k"), 800); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await step("keys", async () => { for (const k of "bench") { await page.keyboard.press(k); await sleep(150); } }, 100);
  await step("close", key("Escape"), 700);
  await step("settings", () => page.getByRole("button", { name: "Settings", exact: true }).first().click(), 1200);
  await step("back", key("Escape"), 1200);
  await step("nothing", async () => {}, 1000);
} finally { await browser?.close(); await s.stop(); fs.rmSync(home, { recursive: true, force: true }); }
