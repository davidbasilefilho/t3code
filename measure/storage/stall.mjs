// node --experimental-import-meta-resolve stall.mjs <checkout> <dir> <seconds> [gapMs]
import {createRequire} from 'node:module'; import {pathToFileURL} from 'node:url'; import fs from 'node:fs'; import {performance} from 'node:perf_hooks';
const [,, root, dir, secs, gap='25']=process.argv;
const parent=pathToFileURL(root+'/packages/shared/src/x.ts').href; const imp=(s)=>import(import.meta.resolve(s,parent));
const Effect=await imp('effect/Effect'); const SqlClient=await imp('effect/sql/SqlClient');
const C=await import(root+'/packages/shared/src/nodeSqliteClient.ts');
fs.rmSync(dir,{recursive:true,force:true}); fs.mkdirSync(dir,{recursive:true});
const file=dir+'/s.sqlite'; const d=[]; const body='x'.repeat(2500);
await Effect.runPromise(Effect.gen(function*(){
  const sql=yield* SqlClient.SqlClient;
  yield* sql`PRAGMA journal_mode=WAL`; yield* sql`PRAGMA synchronous=NORMAL`; yield* sql.unsafe(`PRAGMA journal_size_limit=${128*1024*1024}`);
  yield* sql`CREATE TABLE e(id INTEGER PRIMARY KEY, k TEXT, t TEXT, p TEXT)`; yield* sql`CREATE UNIQUE INDEX a ON e(k)`; yield* sql`CREATE INDEX b ON e(t,k)`; yield* sql`CREATE TABLE m(id INTEGER PRIMARY KEY, v INT)`;
  console.log('READY',process.pid);
  const end=performance.now()+secs*1000; let i=0;
  while(performance.now()<end){ const t0=performance.now();
    yield* C.withAtomicBatches(sql,(batch)=>batch([0,1,2].map(j=>sql`INSERT INTO e(k,t,p) VALUES(${crypto.randomUUID()},${'t'+(i%5)},${body})`).concat([sql`INSERT INTO m VALUES(1,${i}) ON CONFLICT(id) DO UPDATE SET v=excluded.v`])));
    d.push([t0,performance.now()-t0]); i++; yield* Effect.sleep(+gap);
  }
}).pipe(Effect.provide(C.layer({filename:file,writerWorker:true,readerWorker:true}))));
const s=d.map(x=>x[1]).sort((a,b)=>a-b); const q=p=>s[Math.min(s.length-1,Math.floor(p*s.length))].toFixed(1);
console.log(JSON.stringify({writes:s.length,p50:q(.5),p95:q(.95),p99:q(.99),p999:q(.999),max:q(1),over100:s.filter(x=>x>100).length,over500:s.filter(x=>x>500).length,stalledMs:Math.round(s.filter(x=>x>100).reduce((a,b)=>a+b,0))}));
console.log('stalls at s:',d.filter(x=>x[1]>100).map(x=>(x[0]/1000).toFixed(1)+':'+x[1].toFixed(0)).join(' '));
process.exit(0);
