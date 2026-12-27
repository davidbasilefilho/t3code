// node palette.mjs <checkout> <name>: profiles the palette open, five keys and settings, on a copy of the seed.
import fs from "node:fs"; import path from "node:path"; import { execFileSync } from "node:child_process";
import { HERE, SEED, startServer, sleep, playwright } from "./lib.mjs";
const [checkout, name] = process.argv.slice(2); const { chromium } = playwright(checkout);
const { environmentId, ids } = JSON.parse(fs.readFileSync(path.join(SEED, "ids.json"), "utf8"));
const home = fs.mkdtempSync(path.join(HERE, "run-")); execFileSync("cp", ["-a", "--reflink=auto", path.join(SEED, "base"), path.join(home, "base")]);
const s = await startServer(checkout, home); let browser; const dir = path.join(HERE, "profiles", name); fs.mkdirSync(dir, { recursive: true });
try {
  const pair = /https?:\/\/\S+\/pair#token=\S+/.exec(await s.cli(["pair", "--label", "bench"]))[0];
  browser = await chromium.launch({ headless: true, args: ["--enable-gpu-rasterization"] });
  const page = await (await browser.newContext({ viewport: { width: 1512, height: 900 } })).newPage(); const cdp = await page.context().newCDPSession(page);
  await page.goto(pair); await page.waitForSelector("[data-sidebar-row]", { timeout: 60000 }); await page.goto(`${s.origin}/${environmentId}/${ids.hub}`); await page.waitForSelector("[data-timeline-row-id]"); await sleep(1500);
  await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  const prof = async (label, act) => { await cdp.send("Profiler.start"); await act(); const { profile } = await cdp.send("Profiler.stop"); fs.writeFileSync(path.join(dir, label + ".cpuprofile"), JSON.stringify(profile)); };
  await page.keyboard.press("Control+k"); await sleep(700); await page.keyboard.press("Escape"); await sleep(500);
  await prof("open", async () => { await page.keyboard.press("Control+k"); await sleep(800); });
  await prof("keys", async () => { for (const k of "bench") { await page.keyboard.press(k); await sleep(150); } });
  await page.keyboard.press("Escape"); await sleep(400);
} finally { await browser?.close(); await s.stop(); fs.rmSync(home, { recursive: true, force: true }); }
