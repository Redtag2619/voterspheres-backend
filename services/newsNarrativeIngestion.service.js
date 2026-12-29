import { createTrackedImporter } from "./politicalSignalIngestionHistory.mjs";
import axios from "axios";
import { pool } from "../db/pool.js";
import { positiveFirmId, safeArticleUrl } from "./politicalSignalIntegrity.mjs";
import { createNewsImporter } from "./politicalSignalNewsCore.mjs";

export const importNewsNarrativeSignals=createTrackedImporter(pool,"news",createNewsImporter(pool,(url,options)=>axios.get(url,options)));

export async function getNarrativeDashboard({firmId}) {
 const tenant=positiveFirmId(firmId);
 const {rows:raw}=await pool.query(`
     SELECT *, COUNT(*) OVER()::int AS ni12_total_available
     FROM public.political_signals WHERE firm_id=$1 AND signal_type='news'
     ORDER BY observed_at DESC, created_at DESC, id DESC LIMIT 250
 `,[tenant]);
 const total=raw[0]?.ni12_total_available??0;
 const validDirection=value=>["negative","positive","neutral"].includes(value)?value:"unclassified";
 const rows=raw.map(({ni12_total_available,...row})=>({...row,url:safeArticleUrl(row.url),narrative_classification:validDirection(row.metadata?.narrative_direction)}));
 const direction=row=>row.narrative_classification;
 const avg=rows.length?Math.round(rows.reduce((n,r)=>n+Number(r.signal_score||0),0)/rows.length):0;
 return {summary:{total:rows.length,total_available:total,window_limit:250,
   negative:rows.filter(r=>direction(r)==="negative").length,positive:rows.filter(r=>direction(r)==="positive").length,
   neutral:rows.filter(r=>direction(r)==="neutral").length,unclassified:rows.filter(r=>!["negative","positive","neutral"].includes(direction(r))).length,
   critical:rows.filter(r=>r.risk==="Critical").length, high:rows.filter(r=>r.risk==="High").length,
   average_score:avg,risk:!rows.length?"Unknown":avg>=82?"Critical":avg>=65?"High":avg>=42?"Elevated":"Stable"},
  signals:rows,updated_at:new Date().toISOString(),classification_method:"stored_keyword_labels_not_independently_verified"};
}
