import {DatabaseSync} from 'node:sqlite';
const db=new DatabaseSync(process.argv[2],{readOnly:true});
const prev=new Map(), out=new Map();
for (const r of db.prepare("select sequence,stream_id,event_type,payload_json,metadata_json,occurred_at from orchestration_events order by sequence").iterate()){
  const p=JSON.parse(r.payload_json); const k=r.event_type+':'+(p.id??r.stream_id);
  const q=prev.get(k); prev.set(k,p);
  let sig='first';
  if(q){const d=[];for(const f of new Set([...Object.keys(p),...Object.keys(q)])) if(JSON.stringify(p[f])!==JSON.stringify(q[f])) d.push(f==='status'?`status(${q.status}>${p.status})`:f); sig=d.sort().join(',')||'IDENTICAL';}
  const kk=r.event_type+' | '+(p.type&&r.event_type.startsWith('turn-item')?p.type:'')+' | '+(p.driver??'')+' | '+sig;
  const o=out.get(kk)??{n:0,b:0}; o.n++; o.b+=r.payload_json.length+r.metadata_json.length; out.set(kk,o);
}
for(const [k,o] of [...out].sort((a,b)=>b[1].n-a[1].n).slice(0,60)) console.log(String(o.n).padStart(6),(o.b/1e6).toFixed(2).padStart(7),k);
