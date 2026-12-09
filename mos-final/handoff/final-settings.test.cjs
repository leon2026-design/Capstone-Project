const fs=require('fs'), vm=require('vm'), assert=require('node:assert/strict');
const root=process.argv[2], read=f=>fs.readFileSync(root+'/'+f,'utf8');
let p={FINAL_ADMIN:'owner@example.test',FINAL_SCRIPT_ID:'final-script-fixture',FINAL_DEV_SCRIPT_ID:'dev-script-fixture',PARSER_INPUT_FOLDER:'fixture-input-folder',PARSER_OUTPUT_FOLDER:'fixture-output-folder',CONTACT_DATABASE_SPREADSHEET_ID:'fixture-contact-sheet',SPREADSHEET_DATA_EXTRACTION:'fixture-extraction-sheet'},email='owner@example.test',triggers=[];
const store={getProperties:()=>({...p}),getProperty:k=>p[k]||null,setProperties:o=>Object.assign(p,o),setProperty:(k,v)=>p[k]=v,deleteProperty:k=>delete p[k]};
const obj={isTrashed:()=>false,getAccess:()=>'EDIT',getName:()=>'Resource',getSheets:()=>[],getSheetByName:()=>({getLastRow:()=>1,getDataRange:()=>({getDisplayValues:()=>[]})})};
const ctx=vm.createContext({console,PropertiesService:{getScriptProperties:()=>store},Session:{getActiveUser:()=>({getEmail:()=>email})},
DriveApp:{getFolderById:id=>{if(id==='bad_resource')throw Error();return obj},getFileById:()=>obj},SpreadsheetApp:{openById:()=>obj},
LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){}})},UrlFetchApp:{fetch:()=>({getResponseCode:()=>401})},
ScriptApp:{getScriptId:()=>'final-script-fixture',getProjectTriggers:()=>triggers,newTrigger:name=>{
 const t={getUniqueId:()=>'uid',getHandlerFunction:()=>name,timeBased(){return this},atHour(h){assert.equal(h,16);return this},nearMinute(){return this},inTimezone(){return this},everyDays(){return this},create(){triggers.push(this);return this}};return t;}}});
for(const f of ['FinalSettings.js','Runtime.js','Endpoints.js','Handoff.js'])vm.runInContext(read(f),ctx);
const initial=ctx.finalSettings(); assert.equal(initial.ready,false); assert.equal(initial.enabled,false);
assert.throws(()=>ctx.finalInspect({...initial.resources,PARSER_INPUT_FOLDER:'bad_resource'}));assert.throws(()=>ctx.finalTestConnection('fake'));
ctx.finalSave({...initial,last:"Example",writerIpi:"00123456789",publisher:"Example Publisher"});assert.equal(ctx.finalSettings().ready,true);assert.equal(triggers.length,0);
assert.throws(()=>ctx.mosSetDailyPickup(true),/handoff/);
const queue=ctx.mosGetPickupStatus();assert.equal(queue.enabled,false);p.FINAL_HANDOFF='verified';assert.throws(()=>ctx.mosSetDailyPickup(true),/OpenAI/);
p.OPENAI_API_KEY='fixture';ctx.mosSetDailyPickup(true);ctx.mosSetDailyPickup(true);assert.equal(triggers.length,1);ctx.finalSave(ctx.finalSettings());assert.equal(triggers.length,1);
email='stranger@example.test';assert.throws(()=>ctx.finalSettings(),/administrator/);
console.log('Setup, authorization, missing and rejected key, resource access, cutover guard and repeat schedule checks passed.');
email='owner@example.test';
delete p.MOS_PICKUP_DAILY_CLOCK;
delete p.FINAL_HANDOFF;
const run={runId:'run1',documentId:'doc1',phase:'RESEARCH',state:'PAUSED',sharedBooks:true,scheduled:true};
const expected={contactsImported:2,eligibleContacts:2,contactsResearched:1,platformJobs:2,candidates:1,queuedCount:0,heldCount:0};
const snapshot={source:'dev-script-fixture',resources:initial.resources,
  backups:['backup1','backup2'],state:{MOS_DOCUMENT_RUN:JSON.stringify(run),MOS_PICKUP_ACTIVE:'doc1',MOS_PICKUP_PDF_doc1:JSON.stringify({id:'doc1'})},expected};
p.FINAL_CHECKPOINT_FILE='snapshot';
ctx.DriveApp.getFileById=id=>id==='snapshot'?{getBlob:()=>({getDataAsString:()=>JSON.stringify(snapshot)})}:obj;
const data={MOS_Pickup_Cohorts:[['run1','c1'],['run1','c2']],DJ_Enrichment_Jobs:[['job1','c1','','','','PENDING_REVIEW']]};
ctx.SpreadsheetApp.openById=()=>({getSheetByName:name=>({getDataRange:()=>({getDisplayValues:()=>data[name]})})});
let researched=0;
ctx.mosGetDocumentStatus=()=>({run:{...JSON.parse(p.MOS_DOCUMENT_RUN),...expected,contactsResearched:researched,busy:false}});
ctx.mosGetPickupStatus=()=>({queuedCount:0});
assert.throws(()=>ctx.importPausedCheckpoint_(),/differs from DEV/);
assert.equal(p.MOS_PICKUP_ACTIVE,undefined);assert.equal(p.FINAL_HANDOFF,undefined);
researched=1;
ctx.importPausedCheckpoint_();
assert.equal(p.FINAL_HANDOFF,'verified');assert.equal(JSON.parse(p.MOS_DOCUMENT_RUN).state,'PAUSED');
assert.throws(()=>ctx.importPausedCheckpoint_(),/fresh setup/);
console.log('Checkpoint mismatch rollback, matching paused restore and duplicate import checks passed.');
