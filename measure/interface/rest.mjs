// EXTRA=rest.mjs: agents work, their thread is on screen and nobody touches the page. "used" moves the pointer now and then.
import fs from "node:fs";
export default async ({ b, res, measure, openThread, sleep, s, ids, r1, shot }) => {
  const ms = () => fs.readdirSync(`/proc/${s.pid}/task`).reduce((a, t) => { try { return a + Number(fs.readFileSync(`/proc/${s.pid}/task/${t}/schedstat`, "utf8").split(" ")[0]) / 1e6; } catch { return a; } }, 0);
  const written = () => Number(/write_bytes: (\d+)/.exec(fs.readFileSync(`/proc/${s.pid}/io`, "utf8"))[1]) / 1024;
  const W = Number(process.env.REST ?? 40);
  for (const n of ["l1", "l2", "l3", "s1"]) await s.cli(["thread", "send", ids[n], "STREAM", "--json"]);
  await sleep(3000); await openThread("l1"); await sleep(4000);
  const phase = async (name, act) => {
    let frames = 0, bytes = 0; const on = ({ response }) => { frames++; bytes += response.payloadData.length; };
    await b.page.send("Network.enable"); b.page.on("Network.webSocketFrameReceived", on);
    const c0 = ms(), w0 = written(); await measure(name, act, W);
    res[`${name}.serverMs`] = r1((ms() - c0) / W); res[`${name}.serverKBs`] = r1((written() - w0) / W); res[`${name}.wsFramesS`] = r1(frames / W); res[`${name}.wsKBs`] = r1(bytes / 1024 / W);
    await b.page.send("Network.disable");
  };
  await phase("used", async () => { for (let i = 0; i < W / 5; i++) { await b.page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 700 + i, y: 300 }); await sleep(5000); } });
  await sleep(63000); await phase("rest", () => sleep(W * 1000)); await shot("rest");
  res["rest.focus"] = await b.evaluate("document.hasFocus() ? 1 : 0");
};
