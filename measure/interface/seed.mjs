// node seed.mjs <checkout>: one project, three long threads, a hub, short threads for the sidebar.
import fs from "node:fs"; import path from "node:path"; import { execFileSync } from "node:child_process";
import { SEED, HERE, startServer, sleep } from "./lib.mjs";
const checkout = process.argv[2]; const LONG = Number(process.argv[3] ?? 16);
fs.rmSync(SEED, { recursive: true, force: true });
const base = path.join(SEED, "base"); fs.mkdirSync(path.join(base, "userdata"), { recursive: true }); fs.mkdirSync(path.join(base, "bin"));
const noModel = path.join(base, "bin/no-model"); fs.writeFileSync(noModel, "#!/bin/sh\nexit 1\n"); fs.chmodSync(noModel, 0o755);
const off = Object.fromEntries(["codex","claudeAgent","cursor","githubCopilot","muse","pi","opencode","antigravity"].map((d) => [d, { driver: d, enabled: false, ...(d === "codex" ? { config: { binaryPath: "/bin/false" } } : {}) }]));
fs.writeFileSync(path.join(base, "userdata/settings.json"), JSON.stringify({ defaultModelSelection: { instanceId: "devReplay", model: "bench-mix" },
  providerInstances: { ...off, devReplay: { displayName: "Replay (dev)", driver: "acpRegistry", config: { source: "local", commandPath: process.execPath, commandArgs: [path.join(HERE, "agent.ts")] } } } }));
const project = path.join(HERE, "project"); fs.rmSync(project, { recursive: true, force: true }); fs.mkdirSync(path.join(project, "src"), { recursive: true });
for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(project, `src/module${i}.ts`), `export const m${i} = ${i};\n`.repeat(40));
const git = (...a) => execFileSync("git", ["-c", "user.email=b@b", "-c", "user.name=b", ...a], { cwd: project });
git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "init");
const s = await startServer(checkout, SEED);
try {
  await s.cli(["project", "add", project]);
  const start = async (title, model, turns) => {
    let out;
    for (let i = 0; ; i++) { try { out = await s.cli(["thread", "start", project, "Start", "--title", title, "--provider", "devReplay", "--model", model, "--wait", "--json"], [0, 2]); break; } catch (e) { if (i > 40 || !/not advertised/.test(e.message)) throw e; await sleep(2000); } }
    const id = JSON.parse(out).threadId;
    for (let t = 1; t < turns; t++) await s.cli(["thread", "send", id, `Turn ${t + 1}`, "--wait", "--json"], [0, 2]);
    return id;
  };
  const ids = {};
  ids.hub = await start("Bench hub", "multi-turn", 1);
  await Promise.all(["l1", "l2", "l3"].map(async (n) => { ids[n] = await start(`Bench ${n}`, "bench-mix", LONG); }));
  ids.s1 = await start("Bench s1", "bench-mix", 2);
  for (let i = 0; i < Number(process.env.SIDE ?? 24); i += 4) await Promise.all([0, 1, 2, 3].map((k) => start(`Side ${i + k}`, "multi-turn", 1)));
  const env = await (await fetch(s.origin + "/.well-known/t3/environment")).json();
  fs.writeFileSync(path.join(SEED, "ids.json"), JSON.stringify({ environmentId: env.environmentId, ids }));
  await sleep(4000);
} finally { await s.stop(); }
console.log("seeded");
