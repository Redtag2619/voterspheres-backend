// Bounded parallel source reads. On failure, drain active work before rejecting.
export async function loadWorkspaceSources(loaders, concurrency=3) {
 const entries=Object.entries(loaders), values=new Array(entries.length);
 const width=Math.min(entries.length,Math.max(1,Math.min(3,Number(concurrency)||3)));
 let next=0, failure=null;
 async function worker(){while(!failure){const index=next++;if(index>=entries.length)return;try{values[index]=await entries[index][1]();}catch(error){failure ||= error;}}}
 await Promise.all(Array.from({length:width},()=>worker()));
 if(failure)throw failure;
 return Object.fromEntries(entries.map(([key],index)=>[key,values[index]]));
}
