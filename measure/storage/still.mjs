// still.mjs <db>: rows of a replayed log that a newer row of the same entity follows, by kind and whether they have a run
import {DatabaseSync} from 'node:sqlite'; const db=new DatabaseSync(process.argv[2],{readOnly:true}); const rows=db.prepare("select event_type t,stream_id th,payload_json p,command_id c from orchestration_events order by sequence").all().map(r=>({...r,j:JSON.parse(r.p)}));
const last=new Map(); rows.forEach((r,i)=>last.set(r.th+r.t+r.j.id,i)); const m=new Map(),all=new Map(); const add=(m,k,l)=>{const o=m.get(k)??[0,0];o[0]++;o[1]+=l;m.set(k,o);};
rows.forEach((r,i)=>{ add(all,r.t+' '+(r.j.type??r.j.kind??''),r.p.length); if(last.get(r.th+r.t+r.j.id)!==i) add(m,r.t+' '+(r.j.type??r.j.kind??'')+(r.c?' cmd':'')+(r.j.runId?'':' no run'),r.p.length);});
const show=(m,n)=>[...m].sort((a,b)=>b[1][1]-a[1][1]).slice(0,n).forEach(([k,[c,b]])=>console.log((b/1048576).toFixed(2),c,k)); show(m,18); console.log('--'); show(all,14);
