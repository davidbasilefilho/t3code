// load.window.mjs <checkout> <db> [rounds]: times opening the largest threads as the web client does
import {pathToFileURL} from 'node:url'; import {performance} from 'node:perf_hooks';
const [,,root,file,rounds='12']=process.argv;
const parent=pathToFileURL(root+'/apps/server/src/x.ts').href; const ext=(s)=>import(import.meta.resolve(s,parent)); const own=(p)=>import(root+'/apps/server/src/'+p);
const [Effect,Layer,SqlClient,Logger,Tracer]=await Promise.all(['effect/Effect','effect/Layer','effect/sql/SqlClient','effect/Logger','effect/Tracer'].map(ext));
const NodeServices=await ext('@effect/platform-node/NodeServices'); const NodeCrypto=await ext('@effect/platform-node/NodeCrypto');
const Sqlite=await own('persistence/Sqlite.ts'); const PS=await own('orchestration-v2/ProjectionStore.ts');
const spans=new Map(); let rec=false;
const tracer=Tracer.make({span:(o)=>{const s=new Tracer.NativeSpan(o); const end=s.end.bind(s); s.end=(t,e)=>{end(t,e); if(rec){const ms=Number(t-s.status.startTime)/1e6; const k=s.name+(s.name.startsWith('sql')?' '+String(s.attributes.get('db.query.text')??'').replace(/\s+/g,' ').slice(0,60):''); const x=spans.get(k)??[0,0]; x[0]++; x[1]+=ms; spans.set(k,x);}}; return s;}});
const live=PS.layer.pipe(Layer.provide(NodeCrypto.layerDigest),Layer.provideMerge(Sqlite.layerFromPath(file).pipe(Layer.provide(NodeServices.layer))));
await Effect.runPromise(Effect.gen(function*(){
 const p=yield* PS.ProjectionStoreV2; const sql=yield* SqlClient.SqlClient;
 const ids=yield* sql`SELECT thread_id AS id, count(*) AS n FROM orchestration_v2_projection_turn_items GROUP BY 1 ORDER BY 2 DESC LIMIT 4`;
 for(const {id,n} of ids){ const t=[]; spans.clear(); let size=0,rows=0;
  for(let i=0;i<+rounds;i++){ rec=i>0; const a=performance.now(); const w=yield* p.getThreadSnapshotWindow(id,{rowLimit:200,deferWork:'turn',pruneOffWindowMessages:true,detachPrompt:true,userTurnLimit:20}); t.push(performance.now()-a); rows=w.projection.turnItems.length; size=JSON.stringify(w.projection).length; }
  const first=t.shift(); t.sort((a,b)=>a-b); console.log(`items ${n} window ${rows} json ${(size/1e3).toFixed(0)}kB first ${first.toFixed(0)}ms median ${t[t.length>>1].toFixed(1)}ms min ${t[0].toFixed(1)}ms`);
  for(const [k,[c,ms]] of [...spans].sort((a,b)=>b[1][1]-a[1][1]).slice(0,14)) console.log('    ',(ms/t.length).toFixed(1).padStart(6),'ms',(c/t.length).toFixed(1).padStart(5),'x',k);
 }
}).pipe(Effect.provide(live),Effect.provideService(Tracer.Tracer,tracer),Effect.provide(Logger.layer([]))));
process.exit(0);
