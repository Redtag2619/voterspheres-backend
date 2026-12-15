export const STATES = {"AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California", "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware", "DC": "District of Columbia", "FL": "Florida", "GA": "Georgia", "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa", "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi", "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico", "NY": "New York", "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma", "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota", "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia", "WA": "Washington", "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming"};
export function stateCode(value) {
 const text=String(value||'').trim().toLowerCase();
 return Object.keys(STATES).find(code=>code.toLowerCase()===text||STATES[code].toLowerCase()===text)||'';
}
export function selectPoliticalGraph({nodes=[],edges=[],query='',state='',type='',cycle='',nodeLimit=1000,edgeLimit=3000}) {
 const allNodes=nodes.map(n=>({...n,meta:{...n.meta}})), allEdges=edges.map(e=>({...e}));
 const groups=new Map();
 for(const n of allNodes){const code=stateCode(n.state);if(!code)continue;n.state=code;n.meta.state=code;if(!groups.has(code))groups.set(code,[]);groups.get(code).push(n);}
 for(const [code,records] of groups){
  const id='state-'+code;
  allNodes.push({id,label:STATES[code],type:'state',state:code,meta:{state:code,record_count:records.length,recorded_cycles:[...new Set(records.map(n=>String(n.meta?.cycle||'')).filter(Boolean))].sort(),description:'Geographic grouping of loaded records; public research is labelled separately. Not a verified campaign or payment relationship.'}});
  for(const n of records)allEdges.push({id:id+'-'+n.id+'-geography',source:id,target:n.id,type:'recorded_geography',label:'recorded in state',meta:{basis:'Stored state field; geographic grouping only'}});
 }
 const q=String(query||'').trim().toLowerCase(), geography=stateCode(state);
 const matches=allNodes.filter(n=>(!state||(geography?n.state===geography:String(n.state).toLowerCase()===String(state).toLowerCase()))&&(!type||n.type===type)&&(!q||JSON.stringify(n).toLowerCase().includes(q)));
 const direct=new Set(matches.map(n=>n.id)), keep=new Set(direct);
 if(q||state||type){for(const e of allEdges)if(direct.has(e.source)||direct.has(e.target)){keep.add(e.source);keep.add(e.target);}}
 const ordered=[...allNodes.filter(n=>direct.has(n.id)),...allNodes.filter(n=>keep.has(n.id)&&!direct.has(n.id))];
 const ranked=[...ordered.filter(n=>n.type==='firm'||n.type==='state'),...ordered.filter(n=>n.type!=='firm'&&n.type!=='state')];
 const selected=ranked.slice(0,nodeLimit), ids=new Set(selected.map(n=>n.id));
 const possible=allEdges.filter(e=>ids.has(e.source)&&ids.has(e.target)), selectedEdges=possible.slice(0,edgeLimit);
 return {nodes:selected,edges:selectedEdges,coverage:{available_nodes:ordered.length,returned_nodes:selected.length,omitted_nodes:Math.max(0,ordered.length-selected.length),omitted_edges:Math.max(0,possible.length-selectedEdges.length),cycle:String(cycle||''),note:'Bounded firm records and separately labelled public research; cycle selection uses explicitly stored cycle fields. Undated rows are included only in the all-cycles view. Geographic groups describe recorded state fields.'}};
}
