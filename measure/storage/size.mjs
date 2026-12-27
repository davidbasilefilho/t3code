import {DatabaseSync} from 'node:sqlite'; const db=new DatabaseSync(process.argv[2],{readOnly:true}); const M=1048576;
const rows=db.prepare("select sequence s,event_type t,payload_json p,length(metadata_json) m,stream_id th,command_id c from orchestration_events where occurred_at>='2026-12-25' order by sequence limit 45893").all();
let base=0,out=0,meta=0; const kinds=['turn-item.updated','node.updated','provider-turn.updated','provider-thread.updated','provider-session.updated','run.updated','run-attempt.updated','message.updated','subagent.updated'];
const last=new Map(); const kept=[];
for(const r of rows){ base+=r.p.length; meta+=r.m; const p=JSON.parse(r.p); let l=r.p.length; const o=p.output; if(r.t==='turn-item.updated'&&(p.type==='command_execution'||p.type==='dynamic_tool')&&o!==undefined){ const x=JSON.stringify(o).length+10; out+=x; l-=x; }
 kept.push({l,k:r.t+':'+p.id,t:r.t,sub:p.type==='subagent',full:r.p.length,c:r.c}); }
const n=new Map(); kept.forEach((e,i)=>n.set(e.k,i));
console.log('base',(base/M).toFixed(1),'meta',(meta/M).toFixed(1),'without output',((base-out)/M).toFixed(1));
let run=base-out, cnt=rows.length; for(const t of kinds){ let d=0,c=0; kept.forEach((e,i)=>{ if(e.t===t&&!e.sub&&e.c===null&&n.get(e.k)!==i){d+=e.l;c++;} }); if(t!=='subagent.updated'){run-=d;cnt-=c;} console.log(' superseded',t,c,(d/M).toFixed(1),'running total',(run/M).toFixed(1),cnt); }
let only=base; kept.forEach((e,i)=>{ if(['turn-item.updated','node.updated'].includes(e.t)&&!e.sub&&e.c===null&&n.get(e.k)!==i) only-=e.full; }); console.log('superseded items+nodes alone, output kept',(only/M).toFixed(1));
