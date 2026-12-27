// client.mjs <server tree> <client tree> <full db> <small db> [cursors per thread]
// For every thread and many cursors: the state a client reaches from the old log and from the new one, replayed as ws.ts does.
import {pathToFileURL} from 'node:url'; import {isDeepStrictEqual as eq} from 'node:util'; import {DatabaseSync} from 'node:sqlite';
const [,,server,client,full,small,per='12']=process.argv; const parent=pathToFileURL(server+'/apps/server/src/x.ts').href; const ext=(s)=>import(import.meta.resolve(s,parent)); const own=(p)=>import(server+'/apps/server/src/'+p);
const [Effect,Layer,Stream,Logger]=await Promise.all(['effect/Effect','effect/Layer','effect/Stream','effect/Logger'].map(ext)); const NodeServices=await ext('@effect/platform-node/NodeServices');
const Sqlite=await own('persistence/Sqlite.ts'), OES=await own('persistence/OrchestrationEventStore.ts'), W=await own('orchestration-v2/WireProjection.ts'), C=await own('orchestration-v2/ThreadLiveEventCoalescer.ts');
const P=await import(client+'/packages/client-runtime/src/state/orchestrationV2Projection.ts'), T=await import(client+'/packages/client-runtime/src/state/threadStream.ts');
const read=(f)=>Effect.runPromise(Effect.gen(function*(){const s=yield* OES.OrchestrationEventStore; return yield* Stream.runCollect(s.readAgentEvents({skipUnknownEventTypes:true}));}).pipe(Effect.provide(OES.layer.pipe(Layer.provideMerge(Sqlite.layerFromPath(f).pipe(Layer.provide(NodeServices.layer))))),Effect.provide(Logger.layer([]))));
const seqOf=(f)=>{const d=new DatabaseSync(f,{readOnly:true}); return new Map(d.prepare('select event_id e,sequence s from orchestration_events').all().map(x=>[x.e,x.s]));};
const group=(xs)=>Map.groupBy(Array.from(xs),(x)=>x.event.threadId); const A=group(await read(full)), B=group(await read(small));
const wire=(xs)=>C.coalesceLiveUpdatedEvents(xs.map((s)=>({kind:'event',sequence:s.sequence,event:W.projectDomainEventForWire(s.event)})));
const empty=(thread)=>({thread,runs:[],attempts:[],nodes:[],subagents:[],providerSessions:[],providerThreads:[],providerTurns:[],runtimeRequests:[],messages:[],plans:[],turnItems:[],checkpointScopes:[],checkpoints:[],contextHandoffs:[],contextTransfers:[],visibleTurnItems:[],updatedAt:thread.updatedAt});
const bySort=(xs)=>[...xs].sort((a,b)=>a.id<b.id?-1:1); let checks=0,replaced=0,full_=0; const bad=new Map(), order=new Map(); const note=(m,k,t)=>{const o=m.get(k)??[0,new Set()]; o[0]++; o[1].add(t); m.set(k,o);};
const seed=new DatabaseSync(full,{readOnly:true});
const seq=[...seqOf(full)], small_=seqOf(small); let same=0; for(const [e,s] of small_) if(seqOf===0||seq.length) same+=1;
const fullSeq=new Map(seq); for(const [e,s] of small_) if(fullSeq.get(e)!==s) note(bad,'sequence differs','*');
let headBad=0; for(const [id,a] of A){ const b=B.get(id)??[]; if(a.at(-1).event.id!==b.at(-1)?.event.id) headBad++; const created=a.find(x=>x.event.type==='thread.created')??a.find(x=>x.event.type.startsWith('thread.')&&x.event.payload.id===id); if(!created) continue; const start=a.indexOf(created);
 const cuts=new Set([start]); for(let i=1;i<=+per;i++) cuts.add(start+Math.floor((a.length-1-start)*i/(+per+1)));
 for(const partial of [null,{latestLocalTurnOrdinal:null}]){ let base={projection:empty(created.event.payload),sequence:0,partial,historyCursor:null}; let at=start;
  for(const cut of [...cuts].sort((x,y)=>x-y)){ while(at<cut){ base=T.applyThreadStreamItem(base,{kind:'event',sequence:a[at].sequence,event:W.projectDomainEventForWire(a[at].event)}); at++; }
   // A partial client starts from a snapshot of the last rows only: forget the older items.
   let from=base; if(partial){ const keep=20; const items=base.projection.turnItems.slice(-keep); const ids=new Set(items.map(x=>x.id)); const rows=base.projection.visibleTurnItems.filter(r=>ids.has(r.sourceItemId)); from={...base,projection:{...base.projection,turnItems:items,visibleTurnItems:rows.map((r,position)=>({...r,position}))},partial:{latestLocalTurnOrdinal:items.length?Math.max(...items.map(x=>x.ordinal)):null}}; }
   const after=cut===start?0:a[cut-1].sequence; const go=(xs)=>wire(xs.filter(x=>x.sequence>after)).reduce(T.applyThreadStreamItem,from); const x=go(a),y=go(b); checks++; full_+=a.filter(x=>x.sequence>after).length; replaced+=b.filter(x=>x.sequence>after).length;
   for(const k of Object.keys(x.projection)){ const p=x.projection[k],q=y.projection[k]; if(eq(p,q)) continue; if(Array.isArray(p)&&k!=='visibleTurnItems'&&eq(bySort(p),bySort(q))) note(order,k+(partial?' partial':''),id); else note(bad,k+(partial?' partial':''),id); }
   if(x.sequence!==y.sequence||!eq(x.partial,y.partial)) note(bad,'cursor',id); } } }
console.log({threads:A.size,checks,eventsReplayedOld:full_,eventsReplayedNew:replaced,streamHeadsMissing:headBad}); const show=(m)=>[...m].map(([k,[n,t]])=>`${k}: ${n} checks in ${t.size} threads`); console.log('different state',show(bad)); console.log('same rows in another order',show(order)); process.exit(0);
