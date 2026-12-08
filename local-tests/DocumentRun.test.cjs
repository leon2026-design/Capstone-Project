const test=require('node:test'),assert=require('node:assert/strict');
const {setup,BASE_HEADERS}=require('./support/marketingFixture.cjs');
const {Book,Sheet}=require('./support/marketingFixture.cjs');
function fixture(){
 const t=setup(['DJIdentityResolver.js','DJIdentityReview.js','DJEngagementLinker.js','DJFollowUpQueue.js','apiInventory.js','ImportIntegration.js','MarketingAgent.js','DJEnrichment.js','DJEnrichmentOpenAIProvider.js','DJEnrichmentLive.js','test-console/Config.js','test-console/DocumentRun.js','test-console/DailyPickup.js']);
 const c=t.context,p=t.properties,realContext=c.mosDocumentContext_;let folder='INPUT',bytes='pdf',paid=0;const batches=[];
 const legacy={run:c.runDJEnrichmentLive,read:c.djEnrichmentReadTargets,identity:c.djEnrichmentIdentity},errors=[];
 c.console.error=e=>errors.push(String(e));
 const iterator=items=>{let i=0;return{hasNext:()=>i<items.length,next:()=>items[i++]};};
 const pdf={getId:()=> 'PDF_ID',getName:()=> 'real.pdf',getMimeType:()=> 'application/pdf',isTrashed:()=>false,
  getBlob:()=>({getBytes:()=>Buffer.from(bytes)}),getParents:()=>iterator([{getId:()=>folder}])};
 const input={getFiles:()=>iterator(folder==='INPUT'?[pdf]:[])};
 const store={getProperty:k=>p[k]??null,setProperty:(k,v)=>p[k]=v,deleteProperty:k=>delete p[k],getProperties:()=>({...p}),setProperties:v=>Object.assign(p,v)};
 c.PropertiesService.getScriptProperties=()=>store;
 c.Utilities.newBlob=s=>({getBytes:()=>Buffer.from(s),getDataAsString:()=>s});
 c.DriveApp={getFileById:()=>pdf};
 const ctx={p,input,output:{},db:t.books.DATABASE,source:t.books.SOURCE};
 c.mosDocumentContext_=()=>ctx;
 c.runMarketingAgent=()=>{paid++;c.createCampaignHistoryStore(t.master);for(let i=1;i<=11;i++)t.master.appendRow(BASE_HEADERS.map(h=>({'Contact ID':'CT-'+i,'Name / DJ Alias':'DJ Name '+i})[h]||''));p.MA_REPORT_PDF_ID=JSON.stringify({state:'IMPORTED'});folder='OUTPUT';};
 c.runDJEnrichmentLive=()=>{const ids=p.MA06_CONTACT_IDS.split(',');batches.push(ids);const sh=ctx.db.getSheetByName('DJ_Enrichment_Jobs')||ctx.db.insertSheet('DJ_Enrichment_Jobs');if(!sh.getLastRow())sh.appendRow(['Job ID','Contact ID','Observation ID','Research Target','Provider','Job Status','Attempt Count','Created At','Updated At']);for(const id of ids)for(const platform of ['INSTAGRAM','WEBSITE'])sh.appendRow([id+'-'+platform,id,'',platform,'openai','PENDING_REVIEW',1]);};
 c.djEnrichmentReadTargets=()=>t.master.rows.slice(1).map(r=>({contactId:r[0],name:r[1]}));
 c.djEnrichmentIdentity=t=>({usable:!!t.name});
 p.MA06_PLATFORMS='INSTAGRAM,WEBSITE';p.OPENAI_REASONING_EFFORT='low';p.OPENAI_RESEARCH_REASONING_EFFORT='medium';p.MA06_MAX_CONTACTS_PER_RUN='5';
 return {...t,c,p,ctx,pdf,batches,realContext,legacy,errors,paid:()=>paid,archive:()=>folder='OUTPUT',changePdf:()=>bytes='changed'};
}
function start(t){const s=t.c.mosStartDocumentTest();assert.equal(s.ready,true,JSON.stringify(s));return s.run.runId;}
test('web PDF upload requires Input edit access and queues identical contents only once without starting processing', () => {
 const t = fixture();
 const files = [];
 let access = 'VIEW';
 t.c.Session = {getActiveUser: () => ({getEmail: () => 'uploader@example.test'})};
 t.ctx.input.getAccess = () => access;
 t.ctx.input.getFilesByType = () => {
  const items = files.values();
  let next = items.next();
  return {hasNext: () => !next.done, next: () => { const file = next.value; next = items.next(); return file; }};
 };
 t.ctx.input.createFile = blob => {
  const file = {getId: () => 'UPLOADED_PDF', getDateCreated: () => new Date(t.clock.now),
   getBlob: () => blob, getSize: () => blob.getBytes().length, isTrashed: () => false};
  files.push(file);
  return file;
 };
 t.c.Utilities.base64Decode = value => Buffer.from(value, 'base64');
 t.c.Utilities.newBlob = bytes => ({getBytes: () => bytes});
 const request = (name, contents) => ({name, base64: Buffer.from(contents).toString('base64')});
 const upload = name => t.c.mosUploadPickupReport(request(name, '%PDF-1.7 mock'));
 assert.equal(upload('Report.pdf').code, 'REPORT_UPLOAD_ACCESS_REQUIRED');
 assert.equal(files.length, 0);
 access = 'EDIT';
 assert.equal(t.c.mosUploadPickupReport(request('Fake.pdf', 'text')).code, 'INVALID_PDF');
 const result = upload('Report.pdf');
 assert.equal(result.ok, true, result.code);
 assert.equal(result.pickup.queuedCount, 1);
 assert.equal(result.pickup.enabled, false);
 assert.equal(upload('Renamed.pdf').duplicate, true);
 assert.equal(files.length, 1);
 delete t.p.MOS_PICKUP_PDF_UPLOADED_PDF;
 assert.equal(upload('Retry.pdf').pickup.queuedCount, 1);
 assert.equal(files.length, 1);
 assert.equal(t.paid(), 0);
 assert.equal(t.p.MOS_PICKUP_BATCH_CLOCK, undefined);
});

function importReport(t){const id=start(t);const s=t.c.mosAdvanceDocumentTest(id);assert.equal(s.run.phase,'RESEARCH',JSON.stringify(s));return id;}
test('read-only status does not start extraction or create run state',()=>{const t=fixture();const s=t.c.mosGetDocumentStatus();assert.equal(s.run,null);assert.equal(t.paid(),0);assert.equal(t.p.MOS_DOCUMENT_RUN,undefined);});
test('start is idempotent and does not perform paid work',()=>{const t=fixture();const id=start(t);assert.equal(start(t),id);assert.equal(t.paid(),0);});
test('full document progresses through 5, 5, 1 contacts without resetting data or auto-approval',()=>{const t=fixture(),id=importReport(t);for(let i=0;i<3;i++)t.c.mosAdvanceDocumentTest(id);const s=t.c.mosGetDocumentStatus();assert.deepEqual(t.batches.map(b=>b.length),[5,5,1]);assert.equal(s.run.state,'COMPLETE');assert.equal(s.run.contactsResearched,11);assert.equal(s.run.platformJobs,22);assert.equal(s.run.imported,true);assert.equal(s.run.archived,true);assert.equal(t.paid(),1);assert.equal(t.master.getLastRow(),12);t.c.mosAdvanceDocumentTest(id);assert.equal(t.batches.length,3);});
test('database containing imported data cannot start a new document',()=>{const t=fixture();t.master.appendRow(['CT-existing']);const s=t.c.mosStartDocumentTest();assert.equal(s.code,'FRESH_DEV_DATABASE_REQUIRED');assert.equal(t.paid(),0);});
test('stale cohort is rejected without replacing contact IDs',()=>{const t=fixture();t.p.MA06_CONTACT_IDS='CT-old';assert.equal(t.c.mosStartDocumentTest().code,'STALE_COHORT_OR_LEASE');assert.equal(t.p.MA06_CONTACT_IDS,'CT-old');});
test('pause prevents subsequent batches; resume continues the same run',()=>{const t=fixture(),id=importReport(t);t.c.mosControlDocumentTest('pause');t.c.mosAdvanceDocumentTest(id);assert.equal(t.batches.length,0);assert.equal(t.c.mosControlDocumentTest('resume').run.runId,id);t.c.mosAdvanceDocumentTest(id);assert.equal(t.batches.length,1);});
test('cancelling before extraction requires the current run ID and cannot be resumed', () => {
  const t = fixture(), id = start(t);
  for (const stale of [undefined, 'old-run']) {
    assert.equal(t.c.mosControlDocumentTest('cancel', stale).code, 'DOCUMENT_RUN_MISMATCH');
  }
  assert.equal(t.c.mosControlDocumentTest('cancel', id).run.state, 'CANCELLED');
  assert.equal(t.c.mosControlDocumentTest('resume', id).run.state, 'CANCELLED');
  assert.equal(t.c.mosAdvanceDocumentTest(id).run.state, 'CANCELLED');
  assert.equal(t.paid(), 0);
  assert.equal(t.p.MOS_CANCELLED_PDF_PDF_ID, id);
});

for (const phase of ['extraction', 'research']) {
  test(`cancelling during ${phase} records the active request and blocks the next one`, () => {
    const t = fixture(), id = phase === 'extraction' ? start(t) : importReport(t);
    const worker = phase === 'extraction' ? 'runMarketingAgent' : 'runDJEnrichmentLive';
    t.c[worker] = () => {
      const request = t.c.mosDocumentBeforeRequest_(phase, 'model');
      const cancelled = t.c.mosControlDocumentTest('cancel', id).run;
      assert.equal(cancelled.state, 'CANCELLED');
      assert.equal(cancelled.busy, true);
      t.c.mosDocumentRecordRequest_(request, {input_tokens: 1000}, 0);
      t.c.mosDocumentBeforeRequest_(phase, 'model');
      assert.fail('a second paid request must never be authorized');
    };
    const result = t.c.mosAdvanceDocumentTest(id).run;
    assert.equal(result.state, 'CANCELLED');
    assert.equal(result.busy, false);
    assert.equal(result.usage.requests, 1);
    assert.equal(result.usage.inputTokens, 1000);
    assert.equal(t.errors.length, 0);
    assert.equal(t.master.getLastRow(), phase === 'extraction' ? 1 : 12);
  });
}
test('lock timeout is recoverable and resume preserves the import, cohort and existing jobs',()=>{
 const t=fixture(),id=importReport(t),before=JSON.stringify(t.master.rows);
 const run=t.c.runDJEnrichmentLive;t.c.runDJEnrichmentLive=()=>{throw Error('Lock timeout: another process was holding the lock for too long.');};
 const paused=t.c.mosAdvanceDocumentTest(id);
 assert.equal(paused.run.code,'LOCK_BUSY_RETRYABLE');assert.equal(paused.run.state,'PAUSED');
 assert.equal(paused.run.usage.requests,0);assert.equal(t.paid(),1);
 t.c.runDJEnrichmentLive=run;t.c.mosControlDocumentTest('resume');t.c.mosAdvanceDocumentTest(id);
 assert.equal(t.c.mosGetDocumentStatus().run.contactsResearched,5);
 assert.equal(JSON.stringify(t.master.rows),before);assert.equal(t.paid(),1);
});
test('changed source PDF is rejected before extraction',()=>{const t=fixture(),id=start(t);t.changePdf();const s=t.c.mosAdvanceDocumentTest(id);assert.equal(s.code,'DOCUMENT_CONTENT_CHANGED');assert.equal(t.paid(),0);});
test('second input document prevents all processing',()=>{const t=fixture();t.ctx.input.getFiles=()=>{let i=0;return{hasNext:()=>i<2,next:()=>{i++;return t.pdf}}};assert.equal(t.c.mosStartDocumentTest().code,'INPUT_REQUIRES_ONLY_SELECTED_PDF');});
test('changed imported IDs block research without altering data',()=>{const t=fixture(),id=importReport(t);t.master.rows[1][0]='CT-replaced';const s=t.c.mosAdvanceDocumentTest(id);assert.equal(s.code,'IMPORTED_COHORT_CHANGED');assert.equal(t.batches.length,0);});
test('out-of-cohort queued jobs are rejected',()=>{const t=fixture(),id=importReport(t);const sh=t.ctx.db.insertSheet('DJ_Enrichment_Jobs');sh.appendRow(['Job ID','Contact ID','Observation ID','Research Target','Provider','Job Status','Attempt Count','Created At','Updated At']);sh.appendRow(['bad','CT-outside','','INSTAGRAM','openai','QUEUED',0]);assert.equal(t.c.mosAdvanceDocumentTest(id).code,'OUT_OF_COHORT_JOB');assert.equal(t.batches.length,0);});
test('interrupted execution pauses rather than blindly retrying',()=>{const t=fixture(),id=start(t);const s=JSON.parse(t.p.MOS_DOCUMENT_RUN);s.lease={id:'old',expiresAt:t.clock.now-1};t.p.MOS_DOCUMENT_RUN=JSON.stringify(s);const result=t.c.mosAdvanceDocumentTest(id);assert.equal(result.run.state,'PAUSED');assert.equal(result.run.code,'INTERRUPTED_BATCH_REVIEW_USAGE_BEFORE_RESUME');assert.equal(t.paid(),0);});
test('existing active lease prevents overlap and resume',()=>{const t=fixture(),id=start(t);const s=JSON.parse(t.p.MOS_DOCUMENT_RUN);s.lease={id:'active',expiresAt:t.clock.now+60000};t.p.MOS_DOCUMENT_RUN=JSON.stringify(s);t.c.mosAdvanceDocumentTest(id);assert.equal(t.c.mosControlDocumentTest('resume').code,'CURRENT_BATCH_STILL_RUNNING');assert.equal(t.paid(),0);});
test('stalled research pauses after bounded attempts',()=>{const t=fixture(),id=importReport(t);t.c.runDJEnrichmentLive=()=>{};for(let i=0;i<5;i++)t.c.mosAdvanceDocumentTest(id);assert.equal(t.c.mosGetDocumentStatus().run.code,'NO_PROGRESS_REVIEW_REQUIRED');});
test('receipt records tokens before returning and missing prices never display zero cost',()=>{const t=fixture(),id=start(t);t.c.runMarketingAgent=()=>{const r=t.c.mosDocumentBeforeRequest_('extraction','model');t.c.mosDocumentRecordRequest_(r,{input_tokens:1000,output_tokens:200,output_tokens_details:{reasoning_tokens:100}},0);};const s=t.c.mosAdvanceDocumentTest(id);assert.equal(s.run.usage.inputTokens,1000);assert.equal(s.run.usage.outputTokens,200);assert.equal(s.run.usage.estimatedUsd,null);assert.equal(s.run.usage.unknownUsageRequests,0);});
test('unknown usage remains visible and excludes a complete dollar estimate',()=>{const t=fixture(),id=start(t);t.c.runMarketingAgent=()=>{t.c.mosDocumentBeforeRequest_('extraction','model');throw Error('Bearer private-credential');};const s=t.c.mosAdvanceDocumentTest(id);assert.equal(s.run.state,'PAUSED');assert.equal(s.run.usage.unknownUsageRequests,1);assert.equal(s.run.usage.estimatedUsd,null);assert.ok(!JSON.stringify(s).includes('private-credential'));});
test('prices are snapshotted per request and reasoning is not double counted',()=>{const t=fixture(),id=start(t);t.p.OPENAI_INPUT_USD_PER_1M_TOKENS='1';t.p.OPENAI_OUTPUT_USD_PER_1M_TOKENS='5';t.c.runMarketingAgent=()=>{const r=t.c.mosDocumentBeforeRequest_('extraction','model');t.c.mosDocumentRecordRequest_(r,{input_tokens:1000,output_tokens:200,output_tokens_details:{reasoning_tokens:100}},0);};const s=t.c.mosAdvanceDocumentTest(id);assert.equal(s.run.usage.estimatedUsd,.002);t.p.OPENAI_OUTPUT_USD_PER_1M_TOKENS='100';assert.equal(t.c.mosGetDocumentStatus().run.usage.estimatedUsd,.002);});
test('paid calls outside the controller fail closed',()=>{const t=fixture();assert.throws(()=>t.c.mosDocumentBeforeRequest_('extraction','model'),/DOCUMENT_CONTROLLER_REQUIRED/);});
test('default configuration does not authorize any document experiment',()=>{const t=fixture();assert.equal(t.p.MOS_DOCUMENT_TEST_ENABLED,undefined);});
test('controller invokes the actual enrichment engine with an offline provider',()=>{
 const t=fixture(),id=importReport(t);
 t.c.runDJEnrichmentLive=t.legacy.run;t.c.djEnrichmentReadTargets=t.legacy.read;t.c.djEnrichmentIdentity=t.legacy.identity;
 t.c.djEnrichmentCreateOpenAIProvider=()=>({providerId:'offline',authorized:true,authorizedHosts:['example.test'],supportedPlatforms:['INSTAGRAM','WEBSITE'],capabilities:{searchPublicProfiles:true,retrievePublicProfiles:false,normalizeUserSuppliedUrls:false},usage:{},diagnostics:[],search:()=>({candidates:[]})});
 const result=t.c.mosAdvanceDocumentTest(id);
 assert.notEqual(result.run?.state,'PAUSED',JSON.stringify({result,errors:t.errors}));
 assert.equal(result.run.platformJobs,10);
 assert.equal(result.run.contactsResearched,5);
});
test('actual OpenAI adapter and document accounting work together with mocked responses',()=>{
 const t=fixture(),id=importReport(t);let requests=0;
 t.c.runDJEnrichmentLive=t.legacy.run;t.c.djEnrichmentReadTargets=t.legacy.read;t.c.djEnrichmentIdentity=t.legacy.identity;
 t.p.OPENAI_API_KEY='fixture-private';
 t.c.UrlFetchApp={fetch:()=>{requests++;return{getResponseCode:()=>200,getContentText:()=>JSON.stringify({status:'completed',usage:{input_tokens:100,output_tokens:20},output:[{type:'web_search_call',status:'completed',action:{type:'search',query:'fixture DJ',sources:[]}},{type:'message',content:[{type:'output_text',annotations:[],text:JSON.stringify({identity_pages:[],candidates:[]})}]}]})};}};
 const result=t.c.mosAdvanceDocumentTest(id);
 assert.notEqual(result.run?.state,'PAUSED',JSON.stringify({result,errors:t.errors}));
 assert.equal(result.run.contactsResearched,5,JSON.stringify(result));
 assert.equal(result.run.usage.requests,5);assert.equal(requests,5);
 assert.equal(result.run.usage.unknownUsageRequests,0);
});
function realPolicy(t){
 const {c,p}=t;c.ScriptApp={getScriptId:()=> 'APPROVED_DEV_SCRIPT'};
 p.MOS_SHARED_PROJECT_FOLDER_ID='DEV_PARENT';p.MARKETING_EXTRACTION_PROVIDER='openai';p.OPENAI_API_KEY='private-key';
 const approval={scriptId:'APPROVED_DEV_SCRIPT',parentId:'DEV_PARENT',budgetMode:'UNCAPPED_ONE_DOCUMENT'};
 for(const k of ['PARSER_INPUT_FOLDER','PARSER_OUTPUT_FOLDER','SPREADSHEET_DATA_EXTRACTION','CONTACT_DATABASE_SPREADSHEET_ID'])approval[k]=p[k];
 p.MOS_DOCUMENT_TEST_ENABLED='true';p.MOS_DOCUMENT_TEST_APPROVAL=JSON.stringify(approval);
 c.mosPolicy_=()=>({ok:true,properties:p});
 const iter=values=>{let i=0;return{hasNext:()=>i<values.length,next:()=>values[i++]};};
 const folder={isTrashed:()=>false,getName:()=> 'MOS DEV folder',getParents:()=>iter([{getId:()=> 'DEV_PARENT'}])};
 c.DriveApp.getFolderById=()=>folder;c.DriveApp.getFileById=()=>({...folder,getMimeType:()=> 'application/vnd.google-apps.spreadsheet'});
 return approval;
}
test('real policy permits only the bound DEV resources and explicit uncapped one-document approval',()=>{const t=fixture();realPolicy(t);assert.equal(t.realContext().db,t.ctx.db);});
test('wrong script in document approval rejects before opening resources',()=>{const t=fixture(),a=realPolicy(t);a.scriptId='OTHER_PROJECT';t.p.MOS_DOCUMENT_TEST_APPROVAL=JSON.stringify(a);t.c.DriveApp.getFolderById=()=>{throw Error('unexpected resource read')};assert.throws(()=>t.realContext(),/DOCUMENT_APPROVAL_REQUIRED/);});
test('document approval cannot rebind contact database',()=>{const t=fixture(),a=realPolicy(t);a.CONTACT_DATABASE_SPREADSHEET_ID='OTHER_DATABASE';t.p.MOS_DOCUMENT_TEST_APPROVAL=JSON.stringify(a);assert.throws(()=>t.realContext(),/DOCUMENT_APPROVAL_REQUIRED/);});
test('missing API key is reported without exposing configured secrets',()=>{const t=fixture();realPolicy(t);t.p.OPENAI_API_KEY='';assert.throws(()=>t.realContext(),/OPENAI_API_KEY_REQUIRED/);});
test('wrong effort or oversized contact batch fails closed',()=>{for(const [k,v]of [['MA06_MAX_CONTACTS_PER_RUN','6'],['OPENAI_REASONING_EFFORT','medium'],['OPENAI_RESEARCH_REASONING_EFFORT','low']]){const t=fixture();realPolicy(t);t.p[k]=v;assert.throws(()=>t.realContext(),/DOCUMENT_SETTINGS_MISMATCH/);}});
test('unapproved folder parent fails despite a DEV name',()=>{const t=fixture();realPolicy(t);t.c.DriveApp.getFolderById=()=>({isTrashed:()=>false,getName:()=> 'MOS DEV folder',getParents:()=>({hasNext:()=>false})});assert.throws(()=>t.realContext(),/DEV_FOLDER_INVALID/);});
test('document policy never permits general production/live flags to bypass the base policy',()=>{const t=fixture();realPolicy(t);t.c.mosPolicy_=()=>({ok:false,properties:t.p});assert.throws(()=>t.realContext(),/DEV_BINDINGS_REQUIRED/);});
test('receipts preserve search cost and include no API keys',()=>{const t=fixture(),id=importReport(t);Object.assign(t.p,{OPENAI_INPUT_USD_PER_1M_TOKENS:'1',OPENAI_OUTPUT_USD_PER_1M_TOKENS:'5',OPENAI_WEB_SEARCH_USD_PER_1K_CALLS:'10',OPENAI_API_KEY:'private-api-key'});t.c.runDJEnrichmentLive=()=>{const r=t.c.mosDocumentBeforeRequest_('research','model');t.c.mosDocumentRecordRequest_(r,{input_tokens:1000,output_tokens:200},2);};const s=t.c.mosAdvanceDocumentTest(id);assert.equal(s.run.usage.estimatedUsd,.022);assert.equal(s.run.usage.webSearchCalls,2);assert.ok(!JSON.stringify(t.ctx.db.getSheetByName('MOS_Document_Usage').rows).includes('private-api-key'));});

const nextSource='NEW_EXTRACTION_BOOK',nextDb='NEW_CONTACTS_BOOK',requestId='00000000-0000-4000-8000-000000000001';
function rotationFixture(){
 const t=fixture(),id=importReport(t);for(let i=0;i<3;i++)t.c.mosAdvanceDocumentTest(id);
 const {c,p}=t;const iter=items=>{let n=0;return{hasNext:()=>n<items.length,next:()=>items[n++]};};
 const bookFile=folder=>({isTrashed:()=>false,getMimeType:()=> 'application/vnd.google-apps.spreadsheet',getName:()=> 'MOS DEV new',getParents:()=>iter([{getId:()=>folder}])});
 const files={SOURCE:bookFile('EXTRACTION_FOLDER'),DATABASE:bookFile('CONTACTS_FOLDER'),[nextSource]:bookFile('EXTRACTION_FOLDER'),[nextDb]:bookFile('CONTACTS_FOLDER')};
 c.DriveApp.getFileById=id=>{assert.ok(files[id],id);return files[id];};
 t.books[nextSource]=new Book(nextSource,[new Sheet('Sheet1',1,[])]);
 t.books[nextDb]=new Book(nextDb,[new Sheet('Sheet1',1,[])]);
 p.MOS_APPROVED_DEV_RESOURCES=JSON.stringify({scriptId:'DEV_SCRIPT',PARSER_INPUT_FOLDER:'INPUT',PARSER_OUTPUT_FOLDER:'OUTPUT',SPREADSHEET_DATA_EXTRACTION:'SOURCE',CONTACT_DATABASE_SPREADSHEET_ID:'DATABASE'});
 p.MOS_DOCUMENT_TEST_APPROVAL=p.MOS_APPROVED_DEV_RESOURCES;p.OPENAI_API_KEY='never-archive-this';
 p.MA_JOB_PDF_ID=JSON.stringify({sections:[{done:true}]});p.MA_CONTENT_digest='old-content';
 let archives=0;const output={createFile:(name,body)=>{archives++;const f={getId:()=> 'ARCHIVE_'+archives,getBlob:()=>({getDataAsString:()=>body})};files[f.getId()]=f;return f;}};
 c.mosDocumentContext_=()=>{c.mosDocumentRead_();return{p,input:t.ctx.input,output,db:t.books[p.CONTACT_DATABASE_SPREADSHEET_ID],source:t.books[p.SPREADSHEET_DATA_EXTRACTION]};};
 return {...t,files,output,archives:()=>archives,prepare:()=>c.mosPrepareDocument_(nextSource,nextDb,requestId,'PREPARE_NEW_RUN',null)};
}
test('new session archives only checkpoints, preserves old books and requires a separate Start',()=>{
 const t=rotationFixture(),before=JSON.stringify(t.master.rows),oldState=t.p.MOS_DOCUMENT_RUN;
 const result=t.prepare();assert.equal(result.ok,true,JSON.stringify(result));
 assert.equal(JSON.stringify(t.master.rows),before);assert.equal(t.p.MOS_DOCUMENT_RUN,undefined);
 assert.equal(t.p.SPREADSHEET_DATA_EXTRACTION,nextSource);assert.equal(t.p.CONTACT_DATABASE_SPREADSHEET_ID,nextDb);
 assert.equal(t.p.MOS_DOCUMENT_REVIEW_EACH_BATCH,'true');assert.equal(t.p.MA_JOB_PDF_ID,undefined);
 const archive=t.files.ARCHIVE_1.getBlob().getDataAsString();assert.ok(!archive.includes('never-archive-this'));
 assert.equal(JSON.parse(archive).checkpoints.MOS_DOCUMENT_RUN,oldState);assert.equal(t.paid(),1);
 assert.equal(t.prepare().alreadyPrepared,true);assert.equal(t.archives(),1);
});
test('unfinished run and outstanding engine lease cannot be replaced',()=>{
 for(const mode of ['unfinished','lease']){const t=rotationFixture();
 if(mode==='unfinished'){const s=JSON.parse(t.p.MOS_DOCUMENT_RUN);s.state='PAUSED';t.p.MOS_DOCUMENT_RUN=JSON.stringify(s);}else t.p.MA_RUN_LEASE='active';
 const before=JSON.stringify(t.p);assert.equal(t.prepare().ok,false);assert.equal(JSON.stringify(t.p),before);assert.equal(t.archives(),0);}
});
test('rejects populated, reused, same or out-of-folder new books before archiving',()=>{
 for(const mode of ['populated','reused','same','folder']){const t=rotationFixture();let source=nextSource,db=nextDb;
 if(mode==='populated')t.books[nextDb].sheets[0].appendRow(['data']);
 if(mode==='reused')source='DATABASE';if(mode==='same')db=source;
 if(mode==='folder')t.files[nextDb].getParents=()=>({hasNext:()=>false});
 assert.equal(t.c.mosPrepareDocument_(source,db,requestId,'PREPARE_NEW_RUN',null).ok,false);assert.equal(t.archives(),0);}
});
test('archive failure cannot change live bindings or checkpoints',()=>{
 const t=rotationFixture(),before=JSON.stringify(t.p);t.output.createFile=()=>{throw Error('write failure');};
 assert.equal(t.prepare().ok,false);assert.equal(JSON.stringify(t.p),before);
});
test('interrupted property switch blocks work and retry completes the same journal',()=>{
 const t=rotationFixture(),store=t.c.PropertiesService.getScriptProperties(),set=store.setProperties;
 let fail=true;store.setProperties=(...a)=>{if(fail){fail=false;throw Error('interrupted');}return set(...a);};
 t.c.PropertiesService.getScriptProperties=()=>store;
 assert.equal(t.prepare().ok,false);assert.ok(t.p.MOS_DOCUMENT_SWITCH);
 assert.throws(()=>t.c.mosDocumentRead_(),/DOCUMENT_SETUP_INCOMPLETE/);
 assert.throws(()=>t.realContext(),/DOCUMENT_SETUP_INCOMPLETE/);
 assert.equal(t.prepare().ok,true);assert.equal(t.archives(),1);assert.equal(t.p.MOS_DOCUMENT_SWITCH,undefined);
});
test('retry recovers if last acknowledgement was saved but clearing setup guard failed',()=>{
 const t=rotationFixture(),store=t.c.PropertiesService.getScriptProperties(),del=store.deleteProperty;let once=true;
 store.deleteProperty=k=>{if(k==='MOS_DOCUMENT_SWITCH'&&once){once=false;throw Error('interrupted');}return del(k);};
 t.c.PropertiesService.getScriptProperties=()=>store;
 assert.equal(t.prepare().ok,false);assert.ok(t.p.MOS_DOCUMENT_LAST_SWITCH);assert.ok(t.p.MOS_DOCUMENT_SWITCH);
 assert.equal(t.prepare().ok,true);assert.equal(t.p.MOS_DOCUMENT_SWITCH,undefined);assert.equal(t.archives(),1);
});
test('review-each-batch pauses after five and Resume advances the same cohort',()=>{
 const t=fixture();t.p.MOS_DOCUMENT_REVIEW_EACH_BATCH='true';const id=importReport(t);
 let s=t.c.mosAdvanceDocumentTest(id);assert.equal(s.run.state,'PAUSED');assert.equal(s.run.contactsResearched,5);
 t.c.mosAdvanceDocumentTest(id);assert.equal(t.batches.length,1);
 t.c.mosControlDocumentTest('resume');s=t.c.mosAdvanceDocumentTest(id);assert.equal(s.run.state,'PAUSED');assert.equal(s.run.contactsResearched,10);
 t.c.mosControlDocumentTest('resume');s=t.c.mosAdvanceDocumentTest(id);assert.equal(s.run.state,'COMPLETE');assert.equal(s.run.contactsResearched,11);
});

test('daily pickup watches for PDFs only while working and processes the queue independently', () => {
  const t=rotationFixture(), {c,p}=t, timers=new Map(), order=[];
  const oldIds=t.master.rows.slice(1).map(r=>r[0]);
  const bindings=[p.SPREADSHEET_DATA_EXTRACTION,p.CONTACT_DATABASE_SPREADSHEET_ID];
  let counter=0, scans=0, nextDelay;
  const iter=items=>{let i=0;return {hasNext:()=>i<items.length,next:()=>items[i++]};};
  c.ScriptApp={getProjectTriggers:()=>Array.from(timers.values()), deleteTrigger:x=>timers.delete(x.getUniqueId()),
    newTrigger:handler=>({timeBased(){return this},atHour(n){assert.equal(n,16);return this},nearMinute(n){assert.equal(n,0);return this},
      inTimezone(z){assert.equal(z,'America/New_York');return this},everyDays(n){assert.equal(n,1);return this},
      everyMinutes(n){assert.equal(n,5);return this},
      after(n){assert.ok(n>=60000);nextDelay=n;return this},create(){const id=String(++counter),trigger={getUniqueId:()=>id,getHandlerFunction:()=>handler};
        timers.set(id,trigger);return trigger;}})};
  const reports={};
  function add(id, created = 0){
    let parent='INPUT';
    t.files[id]=reports[id]={getId:()=>id,getName:()=>id+'.pdf',getBlob:()=>({getBytes:()=>Buffer.from(id)}),
      getMimeType:()=> 'application/pdf', isTrashed:()=>false,getDateCreated:()=>new Date(created),
      getParents:()=>iter([{getId:()=>parent}]),archive:()=>parent='OUTPUT',remove:()=>parent='OTHER'};
  }
  t.ctx.input.getFilesByType=()=>{scans++;return iter(Object.values(reports).filter(f=>c.mosDocumentParents_(f,'INPUT')));};
  c.SpreadsheetApp.create=()=>assert.fail('Daily pickup must reuse both spreadsheets');
  const researchBatches=[];
  c.runMarketingAgent=()=>{
    const {documentId}=c.mosDocumentRead_();
    if (documentId === 'BROKEN') throw Error('DOCUMENT_CONTENT_CHANGED');
    if (documentId === 'COPY') {
      p.MA_REPORT_COPY=JSON.stringify({state:'IMPORTED',sheetId:123,duplicateOf:'A'});
      reports.COPY.archive();
      return;
    }
    order.push('extract '+documentId);
    const names=documentId==='A'?['Shared DJ','First DJ']:['Shared DJ','Second DJ'];
    const records=names.map(name=>({'Name / DJ Alias':name,'Email Address':name.replace(' ','')+'@example.test',
      'Report Source ID':documentId,'Report Source URL':'https://example.test/'+documentId,
      Rating:'4','Report Generated At':'2026-11-07','Campaign / Release':'Release '+documentId}));
    const sheet=t.addReport(records,undefined,documentId==='A'?123:456);
    c.importReportContactsUnlocked_([sheet.getSheetId()]);
    p['MA_REPORT_'+documentId]=JSON.stringify({state:'IMPORTED',sheetId:sheet.getSheetId()});
    reports[documentId].archive();
  };
  const originalResearch=c.runDJEnrichmentLive;
  c.runDJEnrichmentLive=selected=>{
    order.push('research '+c.mosDocumentRead_().documentId);
    researchBatches.push([...selected.contactIds]);
    originalResearch();
  };
  c.mosSetDailyPickup(true);c.mosSetDailyPickup(true);
  assert.equal(timers.size,1);assert.equal(scans,0);
  assert.equal(p.MOS_PICKUP_SCAN_CLOCK,undefined);
  // Existing installations may have an idle scanner from before the upgrade.
  c.mosPickupEnsureScanner_(c.PropertiesService.getScriptProperties());
  const legacyScanner=p.MOS_PICKUP_SCAN_CLOCK;
  c.mosScanPickup_({triggerUid:legacyScanner});
  assert.equal(scans,0);
  assert.equal(timers.size,1);
  c.mosDailyPickup_({triggerUid:p.MOS_PICKUP_DAILY_CLOCK});
  assert.equal(scans,1);
  assert.equal(timers.size,1);
  assert.equal(p.MOS_PICKUP_BATCH_CLOCK,undefined);
  p.MOS_PICKUP_PDF_HELD=JSON.stringify({id:'HELD',attention:'DOCUMENT_CONTENT_CHANGED',at:1});
  c.mosDailyPickup_({triggerUid:p.MOS_PICKUP_DAILY_CLOCK});
  assert.equal(timers.size,1);
  assert.equal(c.mosGetPickupStatus().attention.count,1);
  delete p.MOS_PICKUP_PDF_HELD;
  add('B', 20);add('A', 10);add('REMOVED', 5);
  c.mosDailyPickup_({triggerUid:p.MOS_PICKUP_DAILY_CLOCK});
  assert.equal(nextDelay,60000);
  assert.equal(timers.size,3);
  const scanner=p.MOS_PICKUP_SCAN_CLOCK;
  c.mosScanPickup_({triggerUid:legacyScanner});
  assert.equal(scans,3);
  p.MOS_PICKUP_STATUS='Processing confidential.pdf';
  p.MOS_PICKUP_LAST_RESULT='confidential.pdf: Report complete.';
  assert.deepEqual(JSON.parse(JSON.stringify(c.mosGetPickupStatus())),{enabled:true,message:'Processing a report.',
    lastResult:'Report complete.',queuedCount:3});
  assert.deepEqual(Array.from(c.mosPickupEntries_(p),entry=>entry.id),['REMOVED','A','B']);
  reports.REMOVED.remove();
  delete t.files.REMOVED;
  add('COPY',15);
  add('BROKEN',12);
  add('CANCEL',7);
  const firstTicket=p.MOS_PICKUP_BATCH_CLOCK;
  c.mosScanPickup_({triggerUid:scanner});
  assert.equal(p.MOS_PICKUP_PDF_REMOVED,undefined);
  assert.ok(p.MOS_PICKUP_PDF_COPY);
  assert.equal(p.MOS_PICKUP_BATCH_CLOCK,firstTicket);
  assert.equal(scans,4);
  const step = c.mosPickupStep_;
  c.mosPickupStep_ = () => { throw Error('LOCK_BUSY_RETRYABLE'); };
  for (const retries of [1,2]) {
    c.mosPickupBatch_({triggerUid:p.MOS_PICKUP_BATCH_CLOCK});
    assert.equal(JSON.parse(p.MOS_PICKUP_PDF_CANCEL).retries, retries);
    assert.match(p.MOS_PICKUP_STATUS, /Retrying/);
  }
  c.mosPickupStep_ = step;
  c.mosPickupBatch_({triggerUid:p.MOS_PICKUP_BATCH_CLOCK});
  assert.equal(nextDelay,60000);
  const cancelledRun = c.mosDocumentRead_();
  assert.equal(cancelledRun.documentId, 'CANCEL');
  // A paused pickup has no successor. Cancellation must restart the queue once.
  c.mosControlDocumentTest('pause', cancelledRun.runId);
  c.mosScanPickup_({triggerUid:scanner});
  assert.equal(p.MOS_PICKUP_SCAN_CLOCK,undefined);
  c.mosPickupBatch_({triggerUid:p.MOS_PICKUP_BATCH_CLOCK});
  assert.equal(p.MOS_PICKUP_BATCH_CLOCK, undefined);
  assert.equal(timers.size,1);
  assert.equal(c.mosControlDocumentTest('resume', cancelledRun.runId).run.state, 'RUNNING');
  assert.equal(timers.size,3);
  c.mosControlDocumentTest('pause', cancelledRun.runId);
  c.mosPickupBatch_({triggerUid:p.MOS_PICKUP_BATCH_CLOCK});
  assert.equal(timers.size,1);
  assert.equal(c.mosControlDocumentTest('cancel', cancelledRun.runId).run.state, 'CANCELLED');
  assert.ok(p.MOS_PICKUP_BATCH_CLOCK);
  const activeScanner=p.MOS_PICKUP_SCAN_CLOCK;
  assert.ok(activeScanner);
  add('LATE');
  for(let n=0;p.MOS_PICKUP_BATCH_CLOCK && n<20;n++) c.mosPickupBatch_({triggerUid:p.MOS_PICKUP_BATCH_CLOCK});
  assert.deepEqual(order,['extract A','research A','extract B','research B'],JSON.stringify(p.MOS_PICKUP_STATUS));
  const held = JSON.parse(p.MOS_PICKUP_PDF_BROKEN);
  assert.equal(held.attention,'DOCUMENT_CONTENT_CHANGED');
  assert.equal(held.checkpoint.documentId,'BROKEN');
  assert.equal(c.mosGetPickupStatus().attention.count,1);
  assert.equal(timers.size,1);assert.equal(t.archives(),0);
  assert.equal(p.MOS_PICKUP_SCAN_CLOCK,undefined);
  const finishedScans=scans;
  c.mosScanPickup_({triggerUid:activeScanner});
  assert.equal(scans,finishedScans);
  assert.equal(p.MOS_PICKUP_PDF_LATE,undefined);
  assert.deepEqual([p.SPREADSHEET_DATA_EXTRACTION,p.CONTACT_DATABASE_SPREADSHEET_ID],bindings);
  assert.deepEqual(t.master.rows.slice(1,1+oldIds.length).map(r=>r[0]),oldIds);
  assert.equal(t.master.getLastRow(),oldIds.length+4);
  assert.deepEqual(researchBatches.map(ids=>ids.length),[2,1]);
  const actionable=t.books.DATABASE.getSheetByName('DJ_Actionable_Contacts').getDataRange().getDisplayValues();
  const status=actionable[0].indexOf('Research Status');
  assert.ok(actionable.slice(1).some(row=>row[status]==='Research finished'), JSON.stringify(actionable));
  assert.equal(c.mosGetDocumentStatus().run.contactsImported,2);
  assert.equal(c.mosGetDocumentStatus().run.contactsResearched,2);
  assert.equal(t.books.SOURCE.getSheets().length,2);
  assert.ok(p.MA_CONTENT_digest && p.MA_REPORT_A && p.MA_REPORT_B && p.MA_REPORT_PDF_ID);
  assert.equal(JSON.parse(p.MA_REPORT_COPY).duplicateOf,'A');
  assert.equal(p.MA_REPORT_CANCEL, undefined);
  assert.ok(c.mosDocumentParents_(reports.CANCEL,'INPUT'));
  assert.ok(c.mosDocumentParents_(reports.LATE,'INPUT'));
  assert.throws(()=>c.mosRetryPickupReport('stale-token'), /REFRESH_QUEUE_BEFORE_RETRY/);
  c.mosRetryPickupReport(held.requestId);
  assert.equal(timers.size,3);
  c.mosPickupBatch_({triggerUid:p.MOS_PICKUP_BATCH_CLOCK});
  assert.equal(JSON.parse(p.MOS_PICKUP_PDF_BROKEN).checkpoint.runId, held.checkpoint.runId);
  assert.equal(c.mosGetPickupStatus().attention.count,1);
  c.mosDailyPickup_({triggerUid:p.MOS_PICKUP_DAILY_CLOCK});
  assert.equal(p.MOS_PICKUP_PDF_CANCEL, undefined);
  assert.ok(p.MOS_PICKUP_PDF_LATE);
  const old=p.MOS_PICKUP_BATCH_CLOCK;c.mosSetDailyPickup(false);c.mosPickupBatch_({triggerUid:old});
  assert.equal(timers.size,0);assert.equal(order.length,4);
});

test('pause during a paid batch leaves the request valid, then pauses the next batch',()=>{
  const t=fixture(),id=importReport(t),research=t.c.runDJEnrichmentLive;
  t.c.runDJEnrichmentLive=()=>{
    const paused=t.c.mosControlDocumentTest('pause',id);
    assert.equal(paused.run.state,'RUNNING');
    assert.equal(paused.run.code,'PAUSE_REQUESTED_WAITING_FOR_BATCH');
    t.c.mosDocumentBeforeRequest_('research','model');
    research();
  };
  const result=t.c.mosAdvanceDocumentTest(id);
  assert.equal(result.run.state,'PAUSED');assert.equal(result.run.contactsResearched,5);
  t.c.mosAdvanceDocumentTest(id);
  assert.equal(t.batches.length,1);
});

test('a removed active report is skipped only before extraction has a checkpoint',()=>{
  for (const started of [false,true]) {
    const t=fixture(),id=start(t),{c,p}=t;
    const run=JSON.parse(p.MOS_DOCUMENT_RUN);run.scheduled=true;run.sharedBooks=true;p.MOS_DOCUMENT_RUN=JSON.stringify(run);
    p.MOS_PICKUP_ACTIVE='PDF_ID';p.MOS_PICKUP_PDF_PDF_ID='{}';p.MOS_PICKUP_PDF_NEXT='{}';
    if(started)p.MA_JOB_PDF_ID=JSON.stringify({sections:[{done:true}]});
    t.ctx.input.getFilesByType=()=>({hasNext:()=>false});
    if(started){
      assert.throws(()=>c.mosPickupStep_(c.PropertiesService.getScriptProperties(),{id:'PDF_ID'}),/QUEUED_PDF_MOVED_OR_CHANGED/);
      assert.equal(c.mosDocumentRead_().state,'PAUSED');
      assert.ok(p.MA_JOB_PDF_ID);assert.ok(p.MOS_PICKUP_PDF_PDF_ID);
    }else{
      assert.match(c.mosPickupStep_(c.PropertiesService.getScriptProperties(),{id:'PDF_ID'}),/Skipped/);
      assert.equal(c.mosDocumentRead_().code,'REMOVED_BEFORE_EXTRACTION');
      assert.equal(p.MOS_PICKUP_PDF_PDF_ID,undefined);
    }
    assert.equal(c.mosDocumentRead_().runId,id);
    assert.ok(p.MOS_PICKUP_PDF_NEXT);assert.equal(t.paid(),0);
  }
});

test('daily pickup leaves changed bytes under a completed Drive ID in Input',()=>{
  const t=fixture();start(t);
  const run=t.c.mosDocumentRead_();
  run.state='COMPLETE';run.phase='COMPLETE';
  t.c.mosDocumentSave_(run);
  t.ctx.input.getFilesByType=t.ctx.input.getFiles;
  t.pdf.moveTo=()=>assert.fail('a changed PDF must not be archived as a duplicate');
  t.changePdf();
  assert.throws(()=>t.c.mosPickupStep_(t.c.PropertiesService.getScriptProperties(),{id:'PDF_ID'}),/DOCUMENT_CONTENT_CHANGED/);
  assert.equal(t.paid(),0);
});

test('automatic parser processes only the selected file and never dispatches folder-wide CSV import',()=>{
  const t=fixture(),c=t.c;
  require('node:vm').runInContext("MOS_DOCUMENT_EXECUTION={pickupId:'selected'}",c);
  let processed=[];
  const f={getId:()=> 'selected', getMimeType:()=> 'application/pdf'};
  c.DriveApp={getFileById:id=>{assert.equal(id,'selected');return f;},getFolderById:()=>({getFiles:()=>{throw Error('rescanned');}})};
  c.MimeType={CSV:'text/csv'};
  c.marketingProcessReport_=file=>{processed.push(file.getId());return {state:'processed',failed:0};};
  c.processCsvFiles=()=>assert.fail('unexpected CSV dispatch');
  assert.equal(c.processNewPDFs({owner:'test'}).processed,1);
  assert.deepEqual(processed,['selected']);
});

test('selected research skips unrelated queued jobs and leaves their processing leases alone',()=>{
  const t=fixture();
  importReport(t);
  const c=t.c;
  c.djEnrichmentReadTargets=t.legacy.read;
  c.djEnrichmentIdentity=t.legacy.identity;
  const provider={providerId:'offline',authorized:true,authorizedHosts:['example.test'],
    supportedPlatforms:['INSTAGRAM','WEBSITE'],capabilities:{searchPublicProfiles:true,retrievePublicProfiles:false,normalizeUserSuppliedUrls:false},
    usage:{},diagnostics:[],search:()=>({candidates:[]})};
  c.djEnrichmentCreateOpenAIProvider=()=>provider;
  const db=t.ctx.db;
  const targets=c.djEnrichmentReadTargets(db).filter(x=>x.contactId==='CT-2');
  c.djEnrichmentQueueTargets(db,targets,[provider],{platforms:['INSTAGRAM','WEBSITE'],maxCandidatesPerRun:2});
  const jobs=db.getSheetByName('DJ_Enrichment_Jobs');
  jobs.getRange(2,6).setValue('PROCESSING');
  const before=JSON.stringify(jobs.rows.slice(1));
  t.legacy.run({contactIds:['CT-1']});
  assert.equal(JSON.stringify(jobs.rows.slice(1,3)),before);
  assert.ok(jobs.rows.length>3);
  assert.ok(jobs.rows.slice(3).every(r=>r[1]==='CT-1'&&!['QUEUED','PROCESSING'].includes(r[5])));
});

function portableSetupFixture() {
  const t = setup(['MarketingAgent.js', 'DJEnrichmentLive.js', 'test-console/Config.js', 'test-console/DocumentRun.js']);
  const {properties:p, context:c} = t;
  for (const key of Object.keys(p)) delete p[key];
  Object.assign(p, {PARSER_INPUT_FOLDER:'TEST_INPUT_FOLDER', PARSER_OUTPUT_FOLDER:'TEST_OUTPUT_FOLDER',
    SPREADSHEET_DATA_EXTRACTION:'TEST_EXTRACTION_BOOK', CONTACT_DATABASE_SPREADSHEET_ID:'TEST_CONTACT_BOOK',
    MOS_SHARED_PROJECT_FOLDER_ID:'TEST_PARENT_FOLDER', OPENAI_API_KEY:'test-fixture-key'});
  c.ScriptApp = {getScriptId: () => 'NEW_TEST_SCRIPT'};
  c.PropertiesService.getScriptProperties = () => ({
    getProperties: () => ({...p}), getProperty: k => p[k] ?? null,
    setProperties: (updates, erase) => {assert.equal(erase,false); Object.assign(p,updates);}
  });
  function file(id) {
    const parent = id === 'TEST_CONTACT_BOOK' ? 'TEST_CONTACTS_FOLDER' : 'TEST_PARENT_FOLDER';
    return {getId: () => id, getName: () => 'MOS DEV ' + id, isTrashed: () => false,
      getMimeType: () => 'application/vnd.google-apps.spreadsheet', getParents: () => {
        let available = id !== 'TEST_PARENT_FOLDER';
        return {hasNext: () => available, next: () => {available=false; return file(parent);}};
      }};
  }
  c.DriveApp = {getFolderById:file, getFileById:file};
  c.SpreadsheetApp.openById = id => ({getId: () => id, getSheets: () => [{}]});
  return {c,p};
}
test('portable setup configures a fresh Marketing console from six properties and can be repeated', () => {
  const {c,p} = portableSetupFixture();
  assert.equal(c.mosConfigureMarketingFromProperties_().ok, true);
  const state = {...p};
  assert.equal(c.mosDocumentContext_().db.getId(), p.CONTACT_DATABASE_SPREADSHEET_ID);
  assert.equal(c.mosConfigureMarketingFromProperties_().ok, true);
  assert.deepEqual(p,state);
});
test('portable setup fails before recording changes with invalid resources or an existing conflicting approval', () => {
  for (const change of [
    (c,p) => {delete p.OPENAI_API_KEY;},
    (c,p) => {p.MOS_SHARED_PROJECT_FOLDER_ID='OTHER_PARENT_FOLDER';},
    (c,p) => {p.MOS_APPROVED_DEV_RESOURCES='{"scriptId":"OTHER_SCRIPT"}';}
  ]) {
    const {c,p} = portableSetupFixture(); change(c,p);
    const before = {...p};
    assert.throws(() => c.mosConfigureMarketingFromProperties_());
    assert.deepEqual(p,before);
  }
});

function interruptedPickup() {
  const t = fixture();
  const {c, p, clock} = t;
  start(t);
  const run = c.mosDocumentRead_();
  run.scheduled = true;
  run.lease = {id: 'sixth', expiresAt: clock.now - 1000};
  c.mosDocumentSave_(run);
  const job = {fileId: run.documentId, digest: run.digest.slice(0, 16),
    sections: Array.from({length: 8}, (_, i) => ({done: i < 6})),
    savedAt: clock.now - 120000, savedLease: 'sixth'};
  c.marketingSaveJob_(job);
  Object.assign(p, {MOS_PICKUP_DAILY_CLOCK: 'daily', MOS_PICKUP_ACTIVE: run.documentId,
    MOS_PICKUP_PDF_PDF_ID: JSON.stringify({id: run.documentId, requestId: 'request'}),
    MOS_PICKUP_BATCH_CLOCK: 'fired', MOS_PICKUP_SCAN_CLOCK: 'scan'});
  return {...t, run, job};
}

test('expired pickup continues only from a durable checkpoint for this lease and PDF', () => {
  const {c, p, run, job, clock} = interruptedPickup();
  const before = p.MOS_DOCUMENT_RUN;
  const status = c.mosGetDocumentStatus().run;
  assert.equal(status.health, 'RECOVERING');
  assert.equal(status.sectionsDone, 6);
  assert.equal(status.progressAt, new Date(job.savedAt).toISOString());
  assert.equal(before, p.MOS_DOCUMENT_RUN);
  let calls = 0;
  c.runMarketingAgent = () => { calls++; assert.notEqual(c.mosDocumentRead_().lease.id, 'sixth'); };
  p.MA_RUN_LEASE = JSON.stringify({expiresAt: clock.now + 60000});
  assert.equal(c.mosAdvanceDocument_(run.runId, run.documentId).run.busy, true);
  assert.equal(calls, 0);
  clock.now += 61000;
  const next = c.mosAdvanceDocument_(run.runId, run.documentId);
  assert.equal(next.run.state, 'RUNNING');
  assert.equal(next.run.health, '');
  assert.equal(calls, 1);
  assert.equal(next.run.sectionsDone, 6);
});

test('expired legacy, mismatched or paused pickup never repeats uncertain paid work', () => {
  for (const mode of ['legacy', 'older', 'digest', 'pause']) {
    const {c, run, job, paid} = interruptedPickup();
    if (mode === 'legacy') delete job.savedLease;
    if (mode === 'older') job.savedLease = 'previous';
    if (mode === 'digest') job.digest = 'different';
    if (mode === 'pause') { run.pauseAfterBatch = true; c.mosDocumentSave_(run); }
    c.marketingSaveJob_(job);
    if (mode !== 'pause') assert.equal(c.mosGetDocumentStatus().run.health, 'INTERRUPTED');
    const next = c.mosAdvanceDocument_(run.runId, run.documentId);
    assert.equal(next.run.state, 'PAUSED');
    assert.equal(next.run.code, mode === 'pause' ? 'PAUSED_BY_USER' : 'INTERRUPTED_BATCH_REVIEW_USAGE_BEFORE_RESUME');
    assert.equal(paid(), 0);
  }
});

test('scanner replaces missed, late and legacy timers once even when the old UID remains visible', () => {
  for (const mode of ['lock', 'late', 'legacy', 'missing']) {
    const {c, p, clock, paid} = interruptedPickup();
    const timers = new Map();
    function add(id, handler) {
      const timer = {getUniqueId: () => id, getHandlerFunction: () => handler};
      timers.set(id, timer);
      return timer;
    }
    add('scan', 'mosScanPickup_');
    add('fired', 'mosPickupBatch_');
    let count = 0;
    c.ScriptApp = {getProjectTriggers: () => [...timers.values()], deleteTrigger: t => timers.delete(t.getUniqueId()),
      newTrigger: handler => ({timeBased() { return this; }, after(ms) { assert.equal(ms, 60000); return this; },
        create() { return add('new' + ++count, handler); }})};
    c.mosPickupScanInput_ = () => {};
    if (mode === 'late') p.MOS_PICKUP_BATCH_DUE = String(clock.now - 121000);
    if (mode === 'missing') delete p.MOS_PICKUP_BATCH_CLOCK;
    if (mode === 'lock') {
      p.MOS_PICKUP_BATCH_DUE = String(clock.now);
      const old = c.LockService;
      let attempts = 0;
      c.LockService = {getScriptLock: () => ({tryLock: () => { attempts++; return false; }})};
      c.mosPickupBatch_({triggerUid: 'fired'});
      assert.equal(attempts, 2);
      assert.equal(p.MOS_PICKUP_MISSED_CLOCK, 'fired');
      c.LockService = old;
    }
    c.mosScanPickup_({triggerUid: 'scan'});
    c.mosScanPickup_({triggerUid: 'scan'});
    c.mosPickupBatch_({triggerUid: 'fired'});
    assert.equal(p.MOS_PICKUP_BATCH_CLOCK, 'new1');
    assert.equal(timers.size, 2);
    assert.equal(p.MOS_PICKUP_MISSED_CLOCK, undefined);
    assert.equal(paid(), 0);
  }
});

test('a legacy interrupted pickup requires confirmation, replaces the old timer and retains six sections', () => {
  const {c, p, run, job, paid} = interruptedPickup();
  delete job.savedLease;
  c.marketingSaveJob_(job);
  const scheduled = [];
  c.mosPickupSchedule_ = n => scheduled.push(n);
  assert.equal(c.mosControlDocumentTest('resume', run.runId).code, 'INTERRUPTED_BATCH_REVIEW_USAGE_BEFORE_RESUME');
  assert.equal(c.mosControlDocumentTest('resume', 'other', true).code, 'DOCUMENT_RUN_MISMATCH');
  assert.deepEqual(scheduled, []);
  const result = c.mosControlDocumentTest('resume', run.runId, true);
  assert.equal(result.run.sectionsDone, 6);
  assert.equal(result.run.runId, run.runId);
  assert.equal(JSON.parse(p.MOS_DOCUMENT_RUN).lease, null);
  assert.deepEqual(scheduled, [1]);
  assert.equal(paid(), 0);
});
