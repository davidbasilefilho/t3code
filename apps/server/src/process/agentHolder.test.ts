// oxlint-disable effecttsgo/node-builtin-import -- a real shell stands in for the agent.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as AgentHolder from "./agentHolder.ts";

// Answers each line it reads, and ends with status 3 once its input ends.
const AGENT = `while read -r line; do echo '{"type":"system","subtype":"init"}'; echo '{"odd'; echo "got $line"; done; exit 3`;
const user = (text: string) => `{"type":"user","text":"${text}"}\n`;

const printed = (stdout: NodeJS.ReadableStream, text: string) =>
  Effect.callback<string>((resume) => {
    let output = "";
    const read = (chunk: unknown) => {
      output += String(chunk);
      if (!output.includes(text)) return;
      stdout.off("data", read);
      resume(Effect.succeed(output));
    };
    stdout.on("data", read);
  });
const ended = (child: AgentHolder.HeldProcess | NodeChildProcess.ChildProcess) =>
  Effect.callback<readonly [number | null, NodeJS.Signals | null]>((resume) => {
    child.once("exit", (code: number | null, signal: NodeJS.Signals | null) =>
      resume(Effect.succeed([code, signal])),
    );
  });

const setup = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-holder-" });
  const server = Layer.build(
    AgentHolder.layer.pipe(
      Layer.provide(ServerConfig.layerTest(directory, directory)),
      Layer.provide(
        Layer.succeed(HostProcess.Environment, { ...process.env, XDG_RUNTIME_DIR: directory }),
      ),
    ),
  ).pipe(
    Effect.map(Context.get(AgentHolder.AgentHolders)),
    Effect.map((holders) => {
      assert(holders !== undefined);
      return holders;
    }),
  );
  return { directory, server };
});

it.layer(NodeServices.layer, { excludeTestServices: true })("AgentHolders", (it) => {
  it.effect("hands a working agent and its turn to the next server", (context) =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) !== "linux") return context.skip();
      const { directory, server } = yield* setup;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const first = yield* server;
      const { directory: held, command, args } = first.hold("/bin/sh", directory);
      const before = first.launch({
        spawner,
        directory: held,
        threadId: "thread",
        unit: undefined,
        command,
        args: [...args, "-c", AGENT],
        env: process.env,
        register: undefined,
      });
      before.stdin.write(user("one"));
      yield* printed(before.stdout, 'got {"type":"user","text":"one"}');
      assert.isTrue(first.isHeld("thread"));
      yield* first.detach;

      const second = yield* server;
      const agent = second.inherited.get("thread");
      assert(agent !== undefined);
      assert.equal(agent.pid, before.pid);
      const after = second.attach(agent);
      after.stdin.write(user("two"));
      const output = yield* printed(after.stdout, '"two"');
      assert.equal(output.match(/got/g)?.length, 2);

      after.stdin.end();
      assert.deepEqual(yield* ended(after), [3, null]);
    }),
  );

  it.effect("ends the agent when its directory is gone", (context) =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) !== "linux") return context.skip();
      const { directory, server } = yield* setup;
      const { directory: held, command, args } = (yield* server).hold("/bin/sleep", directory);
      NodeFS.mkdirSync(held);
      const holder = NodeChildProcess.spawn(command, [...args, "60"], { detached: true });
      holder.stdin.write("go\n");
      yield* printed(holder.stdout, "ready");
      const presence = NodeFS.openSync(`${held}/server`, "r+");
      NodeFS.rmSync(held, { recursive: true });
      NodeFS.closeSync(presence);
      assert.deepEqual(yield* ended(holder), [null, "SIGKILL"]);
    }),
  );
});
