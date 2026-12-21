import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {audit,readInventory} from './engine.mjs';
const args=process.argv.slice(2);
if(args.some(a=>!['--database','--summary'].includes(a)&&!/^--evidence=.+/.test(a))||args.filter(a=>a.startsWith('--evidence=')).length>1)throw Error('Use --database, --summary or --evidence=PATH only. No apply mode.');
const {validateSourcedVendorManifest}=await import(pathToFileURL(resolve('services/sourcedVendorImport.js')));
const m=validateSourcedVendorManifest(JSON.parse(readFileSync('data/sourcedVendorImport.json','utf8')));
const evidence=JSON.parse(readFileSync(args.find(a=>a.startsWith('--evidence='))?.slice(11)??new URL('./evidence.json',import.meta.url),'utf8').replace(/^\uFEFF/,''));
let rows=null;
if(args.includes('--database')){
  let pool, client, stage = "load backend pool";

  try {
    const db = await import(
      pathToFileURL(resolve("db/pool.js"))
    );

    pool = db.pool ?? db.default?.pool ?? db.default;

    if (typeof pool?.connect !== "function") {
      throw Error("Backend pool unavailable");
    }

    stage = "connect";
    client = await pool.connect();

    stage = "read inventory";
    rows = await readInventory(client, m);

  } catch (e) {
    const code = /^[A-Z0-9_]{1,40}$/.test(e.code ?? "")
      ? e.code
      : "unknown";

    const hint = /no encryption|ssl off|ssl required|tls required/i.test(e.message)
      ? " Check TLS requirements."
      : "";

    throw Error(
      "Read-only audit failed at " + stage +
      " (" + code + ")." + hint
    );

  } finally {
    try {
      client?.release(true);
    } finally {
      await pool?.end?.();
    }
  }
}

const r=audit(m,evidence,rows);
console.log(JSON.stringify(r.summary,null,2));
if(!args.includes('--summary')){
  const folder=mkdtempSync(join(tmpdir(),'VoterSpheres-Enrichment-'));
  const save=(name,v)=>writeFileSync(join(folder,name),v,{flag:'wx',mode:0o600});
  function cell(v){
    const s=String(v??'').replace(/[\r\n\t]/g,' ');
    return '"'+(/^\s*[=+@-]/.test(s)?"'":'')+s.replaceAll('"','""')+'"';
  }
  function csv(file,items,example){
    const keys=Object.keys(items[0]??example);
    save(file,'\uFEFF'+[keys,...items.map(x=>keys.map(k=>x[k]))].map(a=>a.map(cell).join(',')).join('\r\n')+'\r\n');
  }
  save('Summary.json',JSON.stringify(r.summary,null,2)+'\n');
  csv('Website-only.csv',r.queue.filter(x=>x.priority===1),r.queue[0]??{external_id:''});
  csv('Contact-queue.csv',r.queue,{external_id:''});
  csv('Review.csv',r.preview,{external_id:'',status:''});
  csv('Duplicates.csv',r.duplicates,{field:'',first_id:'',second_id:''});
  csv('Identity-holds.csv',r.holds,{external_id:'',hold:''});
  console.log('Reports saved in '+folder);
}
if(r.summary.held||r.summary.blocked)process.exitCode=2;
