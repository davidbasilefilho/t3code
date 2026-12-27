// left.mjs <checkout> <db>: what is left after the drops of policy.mjs (adjacent rule), by kind and by field
import {DatabaseSync} from 'node:sqlite';
const [,,root,file]=process.argv; const W=await import(root+'/apps/server/src/orchestration-v2/WireProjection.ts');
const db=new DatabaseSync(file,{readOnly:true}); const M=1048576;
const rows=db.prepare("select sequence s,event_type t,payload_json p,stream_id th,command_id c from orchestration_events where occurred_at>='2026-12-25' order by sequence limit 45893").all();
const kept=rows.map(r=>{ let p=JSON.parse(r.p); if(r.t==='turn-item.updated'&&(p.type==='command_execution'||p.type==='dynamic_tool')&&p.output!==undefined&&r.c===null) p=JSON.parse(JSON.stringify(W.projectTurnItemForWire(p))); return {p,k:r.t+':'+p.id,t:r.t,sub:p.type==='subagent'||p.type==='user_message',c:r.c,th:r.th}; });
const drop=new Set(['turn-item.updated','node.updated','provider-turn.updated','provider-thread.updated','provider-session.updated']);
const prev=new Map(),same=[]; kept.forEach((e,i)=>{const f=e.th+e.t;const q=prev.get(f); if(q!==undefined) same[q]=kept[q].k===e.k; prev.set(f,i);});
const last=new Map(); kept.forEach((e,i)=>last.set(e.k,i)); const known=new Set(); const by=new Map(),fields=new Map();
kept.forEach((e,i)=>{ if(drop.has(e.t)&&!e.sub&&e.c===null&&last.get(e.k)!==i&&(known.has(e.k)||same[i])) return; const first=!known.has(e.k)&&last.get(e.k)!==i; known.add(e.k);
 const key=e.t+' '+(e.p.type??e.p.kind??'')+' '+(first?'first':'last')+(e.c!==null?' cmd':''); const l=JSON.stringify(e.p).length; const o=by.get(key)??[0,0]; o[0]++;o[1]+=l;by.set(key,o);
 for(const [f,v] of Object.entries(e.p)){ const fk=e.t+' '+(e.p.type??e.p.kind??'')+'.'+f; const fo=fields.get(fk)??[0,0]; fo[0]++; fo[1]+=JSON.stringify(v).length+f.length+4; fields.set(fk,fo);} });
const show=(m,n)=>[...m].sort((a,b)=>b[1][1]-a[1][1]).slice(0,n).forEach(([k,[c,b]])=>console.log((b/M).toFixed(2).padStart(6),String(c).padStart(6),k)); show(by,24); console.log(); show(fields,40);
