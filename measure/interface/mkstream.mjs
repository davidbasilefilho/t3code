// Writes stream.ndjson: a long agent turn of text, code, reads, edits and commands.
import fs from "node:fs";
const out=[{type:"transcript_start",provider:"acpRegistry",protocol:"acp.ndjson-jsonrpc",version:"1",scenario:"x"},
{type:"expect_outbound",frame:{kind:"request",method:"session/prompt",params:"<any>"}}];
const up=(update,afterMs)=>out.push({type:"emit_inbound",frame:{kind:"notification",method:"session/update",params:{sessionId:"dev-replay-session",update}},...(afterMs===undefined?{}:{afterMs})});
const msg=t=>up({sessionUpdate:"agent_message_chunk",content:{type:"text",text:t}});
const code=n=>Array.from({length:14},(_,i)=>`export function step${n}_${i}(input: number): number { return input * ${i} + ${n}; }`).join("\n");
for(let n=0;n<240;n++){
  up({sessionUpdate:"agent_thought_chunk",content:{type:"text",text:`Considering step ${n}: the module needs a look before the edit, and the earlier result has to be compared with the new one. `}});
  msg(`### Step ${n}\n\nThe next part reads \`src/module${n%12}.ts\`, compares it with the **previous step** and writes down what moved.\n\n- first the helper that squares its input\n- then the callers in [module](src/module${n%12}.ts)\n- last the tests that cover both\n\n`+(n%3===0?"```ts\n"+code(n)+"\n```\n\n":"")+`Nothing here is hurried, so the thread keeps streaming text and tool rows the way a long agent turn does.\n\n`);
  for(let r=0;r<3;r++){
    up({sessionUpdate:"tool_call",toolCallId:`r-${n}-${r}`,kind:"read",title:`Read src/module${(n+r)%12}.ts`,status:"pending",rawInput:{path:`<workspace>/src/module${(n+r)%12}.ts`}},100);
    up({sessionUpdate:"tool_call_update",toolCallId:`r-${n}-${r}`,status:"completed",content:[{type:"content",content:{type:"text",text:code(n)}}]},150);
  }
  up({sessionUpdate:"tool_call",toolCallId:`e-${n}`,kind:"edit",title:`Edit src/module${n%12}.ts`,status:"pending",rawInput:{path:`<workspace>/src/module${n%12}.ts`},content:[{type:"diff",path:`<workspace>/src/module${n%12}.ts`,oldText:code(n),newText:code(n+1)}]},150);
  up({sessionUpdate:"tool_call_update",toolCallId:`e-${n}`,status:"completed"},150);
  up({sessionUpdate:"tool_call",toolCallId:`x-${n}`,kind:"execute",title:`vp test run src/module${n%12}.test.ts`,status:"in_progress",rawInput:{command:`vp test run src/module${n%12}.test.ts`}},200);
  up({sessionUpdate:"tool_call_update",toolCallId:`x-${n}`,status:"completed",rawOutput:Array.from({length:20},(_,i)=>` ok case ${i} (0 ms)`).join("\n")},1200);
}
out.push({type:"emit_inbound",frame:{kind:"response",method:"session/prompt",result:{stopReason:"end_turn"}}});
fs.writeFileSync("stream.ndjson",out.map(x=>JSON.stringify(x)).join("\n")+"\n");
