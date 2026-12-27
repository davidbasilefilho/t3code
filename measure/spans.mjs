import fs from "node:fs"
const L=process.env.HOME+"/.t3/userdata/logs/server.trace.ndjson"
const all=[]
for(const f of [L+".1",L]) for(const l of fs.readFileSync(f,"utf8").split("\n")){ if(!l)continue; try{const s=JSON.parse(l); all.push({n:s.name,id:s.spanId,p:s.parentSpanId,a:+s.startTimeUnixNano/1e6,d:s.durationMs,b:l.length})}catch{} }
const st=Date.parse("2026-12-25T18:25:36Z")
const x=all.filter(s=>s.a>=st), kid=new Map()
for(const s of x) kid.set(s.p,(kid.get(s.p)||0)+s.d)
const g={}
for(const s of x){const o=g[s.n]??={n:0,self:0,tot:0,b:0,m:0};o.n++;o.b+=s.b;if(s.d<20000){o.self+=Math.max(0,s.d-(kid.get(s.id)||0));o.tot+=s.d;o.m=Math.max(o.m,s.d)}}
const show=(k)=>Object.entries(g).sort((a,b)=>b[1][k]-a[1][k]).slice(0,16).forEach(([n,o])=>console.log(n.slice(0,60).padEnd(61),o.n,"self",Math.round(o.self),"tot",Math.round(o.tot),"max",Math.round(o.m),"KB",Math.round(o.b/1024)))
console.log("spans",x.length,"seconds",(Math.max(...x.map(s=>s.a))-st)/1000);show("self");console.log("-- by count");show("n")
