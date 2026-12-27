// EXTRA=renders.mjs: React commits and renders by cause for one palette key and one second of typing (needs the repo's render probe).
import fs from "node:fs";
export default async ({ b, key, sleep, observers, click, s, ids, openThread }) => {
  const src = fs.readFileSync((process.env.HOME + "/dev/t3code-interface/scripts/metrics/web/probes.ts"), "utf8"); const i = src.indexOf("RENDER_PROBE = `") + 16; const probe = eval("`" + src.slice(i, src.indexOf("})()`;", i) + 4) + "`");
  await b.page.send("Page.addScriptToEvaluateOnNewDocument", { source: probe }); await b.evaluate("window.__l=null;1"); await b.page.send("Page.reload"); await b.until("!!window.__l?.ready"); await sleep(2500); await observers();
  const run = async (name, act, n) => { await b.evaluate("__clientMetricsRenders.start([]),1"); await act(); const r = await b.evaluate("__clientMetricsRenders.stop()"); console.log(`## ${name}: commits/step ${(r.commits / n).toFixed(1)} renders/step ${(r.renders / n).toFixed(0)}`); console.log(r.causes.slice(0, +(process.env.TOP ?? 45)).map((x) => `${(x.count / n).toFixed(1)} ${x.name}`).join("\n")); };
  const what = (process.env.WHAT ?? "palette").split(",");
  if (what.includes("palette")) { await key("k", 2); await sleep(900); for (const c of "be") { await key(c); await sleep(250); } await run("palette keys", async () => { for (const c of "nch") { await key(c); await sleep(300); } }, 3); await key("Escape"); await sleep(500); }
  if (what.includes("stream")) { for (const n of ["l1", "l2", "l3", "s1"]) await s.cli(["thread", "send", ids[n], "STREAM", "--json"]); await sleep(5000); await run("streaming s", () => sleep(8000), 8); await openThread("l2"); await sleep(1500); await openThread("l1"); await sleep(1500); await run("switch", async () => { for (const n of ["l2", "l1", "l2", "l1"]) { await openThread(n); await sleep(900); } }, 4); }
};
