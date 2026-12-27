// wchan.mjs <pid> <seconds> <tid=name,...>: reads which kernel function each thread sleeps in, every ~4 ms. Reads only.
import fs from 'node:fs';
const [,,pid,secs,list]=process.argv; const tids=list.split(',').map(x=>x.split('='));
const idle=new Set(['do_epoll_wait','futex_wait','0','']); const cur=new Map(), agg=new Map(), ev=[]; const end=Date.now()+secs*1000;
const tick=()=>{ const now=performance.now();
 for(const [t,n] of tids){ let w=''; try{w=fs.readFileSync(`/proc/${pid}/task/${t}/wchan`,'utf8')}catch{}
  const p=cur.get(t); if(p&&p.w===w){p.last=now;continue}
  if(p&&!idle.has(p.w)){ const ms=p.last-p.start,k=n+' '+p.w; const g=agg.get(k)??{n:0,ms:0,max:0}; g.n++;g.ms+=ms;g.max=Math.max(g.max,ms);agg.set(k,g); if(ms>80) ev.push(new Date(performance.timeOrigin+p.start).toISOString().slice(11,23)+' '+k+' '+ms.toFixed(0)); }
  cur.set(t,{w,start:now,last:now}); }
 if(Date.now()<end) setTimeout(tick,4); else { for(const [k,g] of [...agg].sort((a,b)=>b[1].ms-a[1].ms)) console.log(k,g.n,g.ms.toFixed(0)+'ms','max',g.max.toFixed(0)); console.log(ev.join('\n')); } };
tick();
