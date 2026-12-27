// EXTRA=styletrace.mjs: which attribute or class change restyled most of the document, per interaction.
import fs from "node:fs";
export default async ({ b, key, sleep, click, openThread }) => {
  const btn = (n) => `[...document.querySelectorAll("button,a,[role=button]")].find((e) => (e.getAttribute("aria-label") ?? e.textContent.trim()) === ${JSON.stringify(n)} && e.checkVisibility())`;
  const trace = async (name, act) => {
    const ev = []; const on = (p) => ev.push(...p.value); b.browser.on("Tracing.dataCollected", on); let done; const end = new Promise((r) => done = r); b.browser.on("Tracing.tracingComplete", () => done());
    await b.browser.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.invalidationTracking"] } });
    await act(); await b.browser.send("Tracing.end"); await end; fs.writeFileSync(`trace-${name}.json`, JSON.stringify(ev)); ev.sort((a, c) => a.ts - c.ts);
    console.log(`## ${name}: recalcs ${ev.filter((e) => e.name === "UpdateLayoutTree" && e.dur > 500).map((e) => `${(e.dur / 1000).toFixed(1)}ms/${e.args?.elementCount}`).join(" ")}`);
    const m = new Map(); for (const e of ev) if (e.name === "StyleRecalcInvalidationTracking" || e.name === "StyleInvalidatorInvalidationTracking") { const d = e.args.data; if (!/subtree|Attribute|Related|Inline|Anim|sheet|Pseudo|inherit/i.test(d.reason ?? "")) continue; const k = `${d.reason} | ${(d.nodeName ?? "").slice(0, 90)} | ${d.extraData ?? ""} | ${(d.selectors ?? []).map((s) => s.selector.slice(0, 90)).slice(0, 2)}`; m.set(k, (m.get(k) ?? 0) + 1); }
    console.log([...m].filter(([k]) => /subtree|HTML|BODY|sheet|Attribute/i.test(k)).sort((a, c) => c[1] - a[1]).slice(0, 14).map(([k, v]) => `${v} ${k}`).join("\n"));
  };
  await key("b", 2); await sleep(700); await key("b", 2); await sleep(700);
  await trace("side", async () => { await key("b", 2); await sleep(600); }); await key("b", 2); await sleep(600);
  await click(btn("Settings")); await sleep(1200); await key("Escape"); await sleep(900);
  await trace("settings", async () => { await click(btn("Settings")); await sleep(900); }); await trace("setclose", async () => { await key("Escape"); await sleep(700); });
  await openThread("hub"); await sleep(1000); await openThread("l2"); await sleep(1000); await openThread("hub"); await sleep(1000);
  await trace("switch", async () => { await openThread("l2"); await sleep(900); });
};
