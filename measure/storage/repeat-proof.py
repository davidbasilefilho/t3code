import sys
p='apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.test.ts'
s=open(p).read(); m='  // regression: #15892 #53514'
t='''  it.effect("TEMP repeats", () =>
    Effect.gen(function* () {
      const h = yield* makeClaudeHarness();
      yield* h.startTurn("Run");
      const tool = (id: string, streamed: string, input: Record<string, unknown>) => [
        F.streamDelta({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name: "Bash", input: {} } }),
        F.streamDelta({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: streamed } }),
        F.assistantToolUse({ id, name: "Bash", input }),
        F.toolResult([{ toolUseId: id, isError: false, content: "OK" }]),
      ];
      yield* h.claude.emitAll([
        ...tool("t-same", '{"command":"ls"}', { command: "ls" }),
        ...tool("t-more", '{"command":"ls","description":"List"}', { command: "ls", description: "List" }),
        F.result({ result: "done" }),
      ]);
      yield* h.awaitTerminal(1);
      const seen = h.harness.events().filter((e: any) => e.type === "turn_item.updated" && e.turnItem.type === "command_execution").map((e: any) => [e.turnItem.nativeItemRef.nativeId, e.turnItem.status, e.turnItem.input, e.turnItem.description]);
      throw new Error("SEEN " + JSON.stringify(seen));
    }).pipe(Effect.provide(layerAdapterTest)),
  );

'''
i=s.index(m); open(p,'w').write(s[:i]+t+s[i:])
