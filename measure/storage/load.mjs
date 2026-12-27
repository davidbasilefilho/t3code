// Install-like disk load: many small files, renames, a synced file now and then. load.mjs <dir> <seconds>
import fs from 'node:fs'; import crypto from 'node:crypto';
const [,,dir,secs]=process.argv; const end=Date.now()+secs*1000; const buf=crypto.randomBytes(1<<20); let n=0,round=0,bytes=0;
while(Date.now()<end){ const d=`${dir}/r${round++%3}`; fs.rmSync(d,{recursive:true,force:true}); fs.mkdirSync(d,{recursive:true});
 for(let i=0;i<6000&&Date.now()<end;i++){ const sz=2000+((i*7919)%60000); const f=`${d}/${i}`; fs.writeFileSync(f+'.t',buf.subarray(0,sz)); fs.renameSync(f+'.t',f); bytes+=sz; n++; if(i%200===0){const h=fs.openSync(f,'r+'); fs.fsyncSync(h); fs.closeSync(h);} } }
fs.rmSync(dir,{recursive:true,force:true}); console.log('load files',n,'MB',(bytes/1e6).toFixed(0));
