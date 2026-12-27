import fs from 'node:fs'; import readline from 'node:readline';
const D=process.env.HOME+'/.t3/userdata/logs/'; const files=[...Array(10).keys()].map(i=>10-i).map(i=>'server.trace.ndjson.'+i).concat('server.trace.ndjson');
const re=new RegExp(process.argv[2]); const min=+process.argv[3]; const attr=process.argv[4]?.split(',')??[];
const out=[];
for(const f of files) for await(const l of readline.createInterface({input:fs.createReadStream(D+f)})){ let s; try{s=JSON.parse(l)}catch{continue}
 if(s.durationMs>=min&&re.test(s.name)) out.push([+s.startTimeUnixNano/1e6,s.durationMs,s.name,attr.map(a=>a+'='+s.attributes?.[a]).join(' ')]);}
out.sort((a,b)=>a[0]-b[0]); for(const o of out.slice(0,120)) console.log(new Date(o[0]).toISOString().slice(11,23),o[1].toFixed(0).padStart(7),o[2],o[3]);
console.log(out.length);
