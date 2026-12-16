import {STAGES,text,failure} from './opportunityWorkflow.js';
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function entry(value){
 if(!record(value)||Object.keys(value).some(key=>!['notes','next_step'].includes(key)))throw failure(400,'Invalid stage notes.');
 return {notes:text(value.notes??'',20000),next_step:text(value.next_step??'',2000)};
}
export function validateStageNotes(value){
 if(!record(value)||Object.keys(value).some(stage=>!STAGES.includes(stage)))throw failure(400,'Invalid stage notes map.');
 return Object.fromEntries(Object.entries(value).map(([stage,value])=>[stage,entry(value)]));
}
export function savedStageNotes(row){
 const saved=validateStageNotes(row.stage_notes??{});
 if(!STAGES.includes(row.stage))throw failure(503,'Stored opportunity stage is unavailable.');
 // The existing current-stage columns remain canonical for compatibility.
 return {...saved,[row.stage]:{notes:text(row.notes??'',20000),next_step:text(row.next_step??'',2000)}};
}
export function mergeStageNotes(row,input,stage){
 const changing=stage!==row.stage;
 if((changing||input.stage_notes!==undefined)&&input.stage_notes_version!==1)throw failure(409,'Reload with the updated opportunity page before changing stage. Existing notes are preserved.');
 const entries={...savedStageNotes(row),...(input.stage_notes===undefined?{}:validateStageNotes(input.stage_notes))};
 const current=entries[stage]??{notes:'',next_step:''};
 entries[stage]=entry({notes:input.notes??current.notes,next_step:input.next_step??current.next_step});
 return {entries,notes:entries[stage].notes,next:entries[stage].next_step};
}
