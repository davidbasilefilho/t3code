// node tr.mjs <trace.json>: per thread, time by event name (self time, thread clock when present).
import fs from "node:fs"; const ev = JSON.parse(fs.readFileSync(process.argv[2], "utf8")); const names = new Map(); const procs = new Map();
for (const e of ev) if (e.ph === "M") { if (e.name === "thread_name") names.set(e.pid + ":" + e.tid, e.args.name); if (e.name === "process_name") procs.set(e.pid, e.args.name); }
const by = new Map(); for (const e of ev) if (e.ph === "X") { const k = e.pid + ":" + e.tid; (by.get(k) ?? by.set(k, []).get(k)).push(e); }
const agg = new Map();
for (const [k, list] of by) { list.sort((a, b) => a.ts - b.ts || b.dur - a.dur); const st = []; const t = procs.get(k.split(":")[0] * 1) + "/" + (names.get(k) ?? "?"); const o = agg.get(t) ?? agg.set(t, new Map()).get(t);
  for (const e of list) { while (st.length && st.at(-1).end <= e.ts) st.pop(); const d = (e.tdur ?? e.dur ?? 0) / 1000; const nm = e.name + (e.args?.src_func ? ":" + e.args.src_func : ""); const c = o.get(nm) ?? o.set(nm, [0, 0]).get(nm); c[0] += d; c[1]++; if (st.length) { st.at(-1).c[0] -= d; } st.push({ end: e.ts + (e.dur ?? 0), c }); } }
const tot = (m) => [...m.values()].reduce((a, c) => a + c[0], 0);
for (const [t, m] of [...agg].sort((a, b) => tot(b[1]) - tot(a[1])).slice(0, 8)) console.log(`\n${t} ${tot(m).toFixed(0)}ms:`, [...m].sort((a, b) => b[1][0] - a[1][0]).slice(0, 14).map(([k, [d, n]]) => `${k} ${d.toFixed(1)}/${n}`).join(", "));
