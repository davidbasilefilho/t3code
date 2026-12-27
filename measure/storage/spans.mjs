import fs from 'node:fs'; import readline from 'node:readline';
const D=process.env.HOME+'/.t3/userdata/logs/'; const files=[...Array(10).keys()].map(i=>10-i).map(i=>'server.trace.ndjson.'+i).concat('server.trace.ndjson');
const m=new Map(); let t0=Infinity,t1=0;
for(const f of files){ for await(const l of readline.createInterface({input:fs.createReadStream(D+f)})){ let s; try{s=JSON.parse(l)}catch{continue}
 const st=+s.startTimeUnixNano/1e6; t0=Math.min(t0,st); t1=Math.max(t1,st);
 const a=s.attributes??{}; let n=s.name; if(n==='sql.execute'||n.startsWith('sql')) n+=' '+String(a['db.operation.name']??'')+' '+String(a['db.query.text']??'').replace(/\s+/g,' ').slice(0,Number(process.argv[2]??70));
 const o=m.get(n)??[]; o.push(s.durationMs); m.set(n,o);} }
console.log('hours',((t1-t0)/3.6e6).toFixed(2));
const q=(a,p)=>a[Math.min(a.length-1,Math.floor(a.length*p))];
const rows=[...m].map(([n,a])=>{a.sort((x,y)=>x-y);return[n,a.length,a.reduce((x,y)=>x+y,0),q(a,.5),q(a,.9),q(a,.99),a.at(-1)]});
const by=process.argv[3]==='n'?1:2; rows.sort((a,b)=>b[by]-a[by]);
for(const r of rows.slice(0,Number(process.argv[4]??70))) console.log(String(r[1]).padStart(7),r[2].toFixed(0).padStart(10),r[3].toFixed(2).padStart(8),r[4].toFixed(2).padStart(8),r[5].toFixed(1).padStart(8),r[6].toFixed(0).padStart(8),r[0]);
