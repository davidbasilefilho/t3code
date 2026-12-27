// Which updates of a running tool item repeat the previous one: counts only, by item type, status pair and what differs.
import {DatabaseSync} from 'node:sqlite'; const db=new DatabaseSync(process.argv[2],{readOnly:true});
const last=new Map(), c=new Map(); let total=0;
for(const r of db.prepare("SELECT payload_json p FROM orchestration_events WHERE event_type='turn-item.updated' ORDER BY sequence").iterate()){ let o; try{o=JSON.parse(r.p)}catch{continue}; const it=o.payload??o; const i=it.turnItem??it; if(!i?.id) continue; total++;
 const {updatedAt,...rest}=i; const s=JSON.stringify(rest); const p=last.get(i.id);
 if(p){ const k=[i.type,p.status+'>'+i.status,p.s===s?'SAME':'diff:'+Object.keys({...p.o,...rest}).filter(x=>JSON.stringify(p.o[x])!==JSON.stringify(rest[x])).join(',')].join(' | '); c.set(k,(c.get(k)??0)+1);} last.set(i.id,{s,o:rest,status:i.status}); }
console.log('total',total); for(const [k,v] of [...c].sort((a,b)=>b[1]-a[1]).slice(0,16)) console.log(v,k);
