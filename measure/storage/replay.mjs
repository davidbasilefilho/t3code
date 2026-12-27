// replay.mjs <checkout> <src.sqlite> <base.sqlite|-> <out.sqlite> <from> <to> [bytype]
// Writes the source's stored agent events (from,to] through the real EventSink into a copy of base, on the real worker client.
import {pathToFileURL} from 'node:url'; import fs from 'node:fs'; import {performance} from 'node:perf_hooks';
const [,,root,src,base,out,from,to,flag]=process.argv;
const parent=pathToFileURL(root+'/apps/server/src/x.ts').href; const ext=(s)=>import(import.meta.resolve(s,parent)); const own=(p)=>import(root+'/apps/server/src/'+p);
const [Effect,Layer,Stream,SqlClient,Logger,Config]=await Promise.all(['effect/Effect','effect/Layer','effect/Stream','effect/sql/SqlClient','effect/Logger','effect/ConfigProvider'].map(ext));
const NodeServices=await ext('@effect/platform-node/NodeServices'); const NodeCrypto=await ext('@effect/platform-node/NodeCrypto');
const Sqlite=await own('persistence/Sqlite.ts'); const OES=await own('persistence/OrchestrationEventStore.ts'); const ES=await own('orchestration-v2/EventStore.ts');
const PS=await own('orchestration-v2/ProjectionStore.ts'); const Sink=await own('orchestration-v2/EventSink.ts'); const CRS=await own('orchestration-v2/CommandReceiptStore.ts');
const EO=await own('orchestration-v2/EffectOutbox.ts'); const Proj=await own('orchestration-v2/ProjectStore.ts'); const TIP=await own('orchestration-v2/TurnItemPositionStore.ts'); const TV=await own('orchestration-v2/ThreadViewers.ts');
for(const x of ['','-wal','-shm']) fs.rmSync(out+x,{force:true});
if(base!=='-') fs.copyFileSync(base,out,fs.constants.COPYFILE_FICLONE);
const db=(f)=>Sqlite.layerFromPath(f).pipe(Layer.provide(NodeServices.layer));
const quiet=Logger.layer([]);
const items=await Effect.runPromise(Effect.gen(function*(){ const s=yield* OES.OrchestrationEventStore; return yield* Stream.runCollect(s.readAgentEvents({afterSequence:+from,throughSequence:+to,skipUnknownEventTypes:true})); }).pipe(Effect.provide(OES.layer.pipe(Layer.provideMerge(db(src)))),Effect.provide(quiet)));
// DROP=1 leaves out what the adapter change no longer sends: a running tool item equal to the previous one but for its time.
const lastItem=new Map(); let dropped=0;
const all=Array.from(items).filter(({event:e,commandId})=>{ if(commandId!==null||e.type!=='turn-item.updated') return true; const {updatedAt,...rest}=e.payload; const s=JSON.stringify(rest); const same=lastItem.get(rest.id)===s; lastItem.set(rest.id,s); if(!(same&&process.env.DROP&&rest.status==='running'&&['command_execution','dynamic_tool'].includes(rest.type))) return true; dropped++; return false; }); const groups=[];
for(let i=0;i<all.length;i++){ const {event,commandId}=all[i]; const g={commandId,events:[event]}; if(commandId!==null) while(all[i+1]?.commandId===commandId) g.events.push(all[++i].event); groups.push(g); }
// LINGER=<ms> joins snapshots the way ProviderCommitBatch does when it waits that long; a control of the same thread ends the wait.
const SNAP=new Set(['node.updated','message.updated','turn-item.updated','plan.updated']); const L=+process.env.LINGER||0; const at=(e)=>new Date(String(e.occurredAt?.epochMilliseconds??e.occurredAt)*1||e.occurredAt).getTime();
if(L){ const joined=[]; let open; for(const g of groups){ const e=g.events[0], t=e.occurredAt.epochMilliseconds; const snap=g.commandId===null&&SNAP.has(e.type); if(open&&(t>open.t+L||open.parts.length>=64||(!snap&&open.parts.some((p)=>p.events[0].threadId===e.threadId)))) open=undefined; if(!snap){ joined.push(g); continue; } if(!open) joined.push(open={t,parts:[],commandId:null,events:[]}); open.parts.push(g); open.events.push(e); } groups.length=0; groups.push(...joined); }
const stores=Layer.mergeAll(OES.layer,ES.layerFromOrchestrationEventStore.pipe(Layer.provide(OES.layer)),Proj.layer,CRS.layer,EO.layer,TIP.layer,TV.layer);
const live=Sink.layerFromStores.pipe(Layer.provideMerge(stores),Layer.provideMerge(PS.layer.pipe(Layer.provide(NodeCrypto.layerDigest))),Layer.provideMerge(db(out)));
const byType=new Map(); const lat=[]; let r;
const walPages=()=>{try{return fs.statSync(out+'-wal').size/4120}catch{return 0}};
await Effect.runPromise(Effect.gen(function*(){
  const sink=yield* Sink.EventSinkV2; const sql=yield* SqlClient.SqlClient;
  if(flag==='bytype') { yield* sql.unsafe('PRAGMA wal_autocheckpoint=0'); }
  const io0=io(); const c0=process.cpuUsage(); const t0=performance.now(); let n=0;
  for(const g of groups){ const t=performance.now(); const before=flag==='bytype'?yield* frames(sql):0;
    const one=g.events.length===1&&g.commandId===null; const e=g.events[0];
    const single=(g)=>{ const one=g.events.length===1&&g.commandId===null; const e=g.events[0]; return sink.write({events:g.events,...(g.commandId===null?{decoded:true}:{commandId:g.commandId}),...(one&&e.type==='node.updated'&&e.payload.kind==='tool_call'?{skipUnchangedNode:true}:{})}); }; yield* (g.parts===undefined||g.parts.length===1?single(g.parts?.[0]??g):sink.withProviderBatch(Effect.forEach(g.parts,single,{discard:true}))).pipe(Effect.catch((err)=>Effect.sync(()=>{n++; if(n<4) console.log('ERR',e.type,String(err.cause?.cause??err.cause??err).slice(0,200))})));
    const ms=performance.now()-t; lat.push(ms);
    if(flag==='bytype'){ const f=(yield* frames(sql))-before; const k=g.commandId===null?e.type+(e.type==='turn-item.updated'?' '+e.payload.type+' '+e.payload.status:e.type==='node.updated'?' '+e.payload.kind+' '+e.payload.status:''):'command '+g.events.map(x=>x.type).slice(0,1); const o=byType.get(k)??{n:0,ms:0,f:0}; o.n++; o.ms+=ms; o.f+=f; byType.set(k,o); }
  }
  if(process.env.WALCOPY) fs.copyFileSync(out+"-wal",process.env.WALCOPY); const wall=performance.now()-t0; const c=process.cpuUsage(c0); const io1=io();
  lat.sort((a,b)=>a-b);
  const [{b}]=yield* sql`SELECT (SELECT page_count FROM pragma_page_count())*4096 AS b`;
  r={writes:groups.length,events:all.length,failed:n,wallMs:Math.round(wall),cpuMs:Math.round((c.user+c.system)/1000),p50:+lat[lat.length>>1].toFixed(3),p99:+lat[Math.floor(lat.length*.99)].toFixed(2),writtenMB:+((io1-io0)/1e6).toFixed(1),dbMB:+(b/1e6).toFixed(2)};
}).pipe(Effect.provide(live),Effect.provide(quiet)));
function io(){ return +/wchar: (\d+)/.exec(fs.readFileSync('/proc/self/io','utf8'))[1]; }
function* frames(sql){ const x=yield* sql.unsafe('PRAGMA wal_checkpoint(NOOP)'); return x[0].log; }
console.log(JSON.stringify({dropped,...r}));
if(flag==='bytype'){ console.log('     n   ms/each  frames/each  frames%  type'); const tot=[...byType.values()].reduce((a,o)=>a+o.f,0); for(const [k,o] of [...byType].sort((a,b)=>b[1].f-a[1].f).slice(0,40)) console.log(String(o.n).padStart(6),(o.ms/o.n).toFixed(2).padStart(9),(o.f/o.n).toFixed(1).padStart(10),(100*o.f/tot).toFixed(1).padStart(8),' ',k); console.log('total frames',tot); }
process.exit(0);
