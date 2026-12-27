// EXTRA=style.mjs : traces one palette open/close (and a settings open) with selector stats and style invalidation reasons.
import fs from "node:fs";
export default async ({ b, key, sleep, click, measure, res }) => {
  const trace = async (name, act) => {
    const ev = []; const on = (p) => ev.push(...p.value); b.browser.on("Tracing.dataCollected", on);
    let done; const end = new Promise((r) => done = r); b.browser.on("Tracing.tracingComplete", () => done());
    await b.browser.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.invalidationTracking", "disabled-by-default-blink.debug", "disabled-by-default-devtools.timeline.stack"] } });
    await act(); await b.browser.send("Tracing.end"); await end; fs.writeFileSync(`trace-${name}.json`, JSON.stringify(ev));
    const u = ev.filter((e) => e.name === "UpdateLayoutTree" && e.dur > 1000).map((e) => `${(e.dur / 1000).toFixed(1)}ms/${e.args?.elementCount}el`);
    console.log(name, "style recalcs >1ms:", u.join(" "));
    const sel = new Map(); for (const e of ev) if (e.name === "SelectorStats") for (const s of e.args?.selector_stats?.selector_timings ?? []) { const k = s.selector; const x = sel.get(k) ?? [0, 0, 0]; x[0] += s["elapsed (us)"]; x[1] += s.match_attempts; x[2] += s.match_count; sel.set(k, x); }
    console.log([...sel].sort((a, b) => b[1][0] - a[1][0]).slice(0, 25).map(([k, v]) => `${v[0]}us tries ${v[1]} hits ${v[2]}  ${k.slice(0, 130)}`).join("\n"));
    const inv = new Map(); for (const e of ev) if (/Invalidat/.test(e.name)) { const d = e.args?.data ?? {}; const k = `${e.name} ${d.reason ?? ""} ${d.invalidationSet ?? ""} ${d.changedAttribute ?? d.changedClass ?? d.changedPseudo ?? ""} ${d.nodeName ?? ""}`.slice(0, 160); inv.set(k, (inv.get(k) ?? 0) + 1); }
    console.log([...inv].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${v} ${k}`).join("\n"));
  };
  await key("k", 2); await sleep(900); await key("Escape"); await sleep(700);
  await trace("open", async () => { await key("k", 2); await sleep(800); });
  await trace("close", async () => { await key("Escape"); await sleep(700); });
};
