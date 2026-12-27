// policy.mjs <checkout> <db>: payload left on the reference events when the log keeps tool items as clients get them, and drops replaced updates but the first
import {DatabaseSync} from 'node:sqlite'; import {isDeepStrictEqual as eq} from 'node:util';
const [,,root,file]=process.argv; const W=await import(root+'/apps/server/src/orchestration-v2/WireProjection.ts');
const db=new DatabaseSync(file,{readOnly:true}); const M=1048576; const B=(s)=>s.length;
const rows=db.prepare("select sequence s,event_type t,payload_json p,stream_id th,command_id c from orchestration_events where occurred_at>='2026-12-25' order by sequence limit 45893").all();
let base=0,wire=0,idem=0,tools=0,cmdTools=0,wireAll=0; const kept=[];
for(const r of rows){ base+=B(r.p); const p=JSON.parse(r.p); let l=B(r.p); let all=l;
 if(r.t==='turn-item.updated'&&(p.type==='command_execution'||p.type==='dynamic_tool')){ const w=W.projectTurnItemForWire(p); const wj=JSON.stringify(w); if(p.output!==undefined){ tools++; if(r.c!==null) cmdTools++; else l=B(wj); if(!eq(JSON.parse(JSON.stringify(W.projectTurnItemForWire(JSON.parse(wj)))),JSON.parse(wj))) idem++; } all=Math.min(l,B(wj)); }
 wire+=l; wireAll+=all; kept.push({l,k:r.t+':'+p.id,t:r.t,sub:p.type==='subagent'||p.type==='user_message',ty:p.type,st:p.status,c:r.c,th:r.th,ref:p.promptSequence}); }
console.log('base',(base/M).toFixed(1),'tool events with output',tools,'with a command id',cmdTools,'not idempotent',idem,'wire form',(wire/M).toFixed(1),'also without output',(wireAll/M).toFixed(1));
const idx=new Map(); kept.forEach((e,i)=>{ (idx.get(e.k)??idx.set(e.k,[]).get(e.k)).push(i); });
for(const adj of [false,true]) { let run=wire,cnt=rows.length; console.log(adj?'first may go when nothing of its thread and type came between':'first always kept');
 // adjacency: newest index per thread+family
 const prevFam=new Map(); const nextSame=new Array(kept.length); // whether next event of the thread's family is the same entity
 kept.forEach((e,i)=>{ const f=e.th+e.t; const q=prevFam.get(f); if(q!==undefined) nextSame[q]=kept[q].k===e.k; prevFam.set(f,i); });
 for(const t of ['turn-item.updated','node.updated','provider-turn.updated','provider-thread.updated','provider-session.updated','run-attempt.updated','message.updated']){ let d=0,c=0;
  for(const [k,v] of idx){ if(kept[v[0]].t!==t) continue; let known=false; for(let n=0;n<v.length-1;n++){ const e=kept[v[n]]; if(e.sub||e.c!==null){known=true;continue;} if(known||(adj&&nextSame[v[n]])){d+=e.l;c++;} else known=true; } }
  run-=d; cnt-=c; console.log(' ',t,c,(d/M).toFixed(1),'->',(run/M).toFixed(1),cnt); } }
