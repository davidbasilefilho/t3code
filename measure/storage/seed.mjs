// seed.mjs <src> <empty db>: adds the rows of threads that existed before the reference day, so its events find them
import {DatabaseSync} from 'node:sqlite'; const [,,src,out]=process.argv; const d=new DatabaseSync(out); d.exec(`PRAGMA foreign_keys=OFF; ATTACH '${src}' AS s`);
const old="thread_id NOT IN (SELECT stream_id FROM s.orchestration_events WHERE event_type='thread.created' AND sequence>=25292)";
for(const t of ['orchestration_v2_projection_threads']) console.log(t,d.prepare(`INSERT OR IGNORE INTO ${t} SELECT * FROM s.${t} WHERE ${old}`).run().changes);
for(const [t,w] of [['orchestration_v2_projection_runs',"json_extract(payload_json,'$.requestedAt')<'2026-12-25'"],['orchestration_v2_projection_turn_items',"updated_at<'2026-12-25'"],['orchestration_v2_turn_item_positions',"turn_item_id IN (SELECT turn_item_id FROM orchestration_v2_projection_turn_items)"]]) console.log(t,d.prepare(`INSERT OR IGNORE INTO ${t} SELECT * FROM s.${t} WHERE ${w}`).run().changes);
console.log(d.prepare("select count(*) n from orchestration_events").get()); d.close();
