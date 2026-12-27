import {DatabaseSync,backup} from 'node:sqlite'; const d=new DatabaseSync(process.argv[2],{readOnly:true}); await backup(d,process.argv[3],{rate:2000}); d.close();
