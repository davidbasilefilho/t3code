// Runs a command and samples its threads' current syscall every ~4 ms; prints blocks longer than MIN ms.
import {spawn} from 'node:child_process'; import fs from 'node:fs'; import {performance} from 'node:perf_hooks';
const MIN=+(process.env.MIN??60); const names={74:'fsync',75:'fdatasync',18:'pwrite',77:'ftruncate',17:'pread'};
const c=spawn(process.argv[2],process.argv.slice(3),{stdio:'inherit'}); let done=false; c.on('exit',()=>{done=true});
const cur=new Map(); const agg=new Map(); const ev=[]; let errs=0;
const tick=()=>{ if(done){ const o=[...agg].map(([k,v])=>[k,v.n,v.ms,v.max]).sort((a,b)=>b[2]-a[2]); console.log('blocked per thread/syscall/file (sampled): count, total ms, max ms'); for(const r of o) console.log(' ',r[0],r[1],r[2].toFixed(0),r[3].toFixed(0)); console.log(ev.slice(0,40).join('\n'),errs?'errs '+errs:''); return; }
 const now=performance.now();
 try{ for(const t of fs.readdirSync(`/proc/${c.pid}/task`)){ let s; try{s=fs.readFileSync(`/proc/${c.pid}/task/${t}/syscall`,'utf8')}catch{errs++;continue}
  const [nr,a0]=s.split(' '); const name=names[nr]; let key; if(name){ let f=''; try{f=fs.readlinkSync(`/proc/${c.pid}/fd/${parseInt(a0,16)}`).split('.').pop()}catch{}; key=`tid${t} ${name} ${f}`; }
  const p=cur.get(t); if(p&&p.key===key){ p.last=now; } else { if(p){ const ms=p.last-p.start; const g=agg.get(p.key)??{n:0,ms:0,max:0}; g.n++; g.ms+=ms; g.max=Math.max(g.max,ms); agg.set(p.key,g); if(ms>=MIN) ev.push(`  ${(p.start/1000).toFixed(1)}s ${p.key} ${ms.toFixed(0)}ms`);} if(key) cur.set(t,{key,start:now,last:now}); else cur.delete(t);} } }catch{}
 setTimeout(tick,3); };
setTimeout(tick,300);
