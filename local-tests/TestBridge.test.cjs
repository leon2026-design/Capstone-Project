const test = require('node:test');
const assert = require('node:assert/strict');
const {setup} = require('./support/marketingFixture.cjs');
const contract = require('../test-console/Bridge.js');
const {processJob, validateConfig, runSuite} = require('../scripts/mos-worker.cjs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const JOB = '11111111-1111-4111-8111-111111111111';
const WORKER = '22222222-2222-4222-8222-222222222222';
const SECOND = '33333333-3333-4333-8333-333333333333';
const config = {environment: 'DEV', scriptId: 'DEV_SCRIPT_ID', folderId: 'DEV_BRIDGE_FOLDER', parentId: 'SHARED_PARENT_FOLDER',
  repoRoot: process.cwd(), authMode: 'token-env'};
function iterator(items) {let index = 0;return {hasNext: () => index < items.length, next: () => items[index++]};}
function request(overrides = {}) {return {protocol: 1, kind: 'fixture-tests', scriptId: config.scriptId, jobId: JOB, workflow: 'market', mode: 'quick',
  createdAt: new Date().toISOString(), expiresAt: new Date(Date.now()+3600000).toISOString(), ...overrides};}
function result(job = request()) {return {schemaVersion: '1', runId: SECOND, workflowId: 'local.'+job.workflow, mode: 'offline', testMode: job.mode,
  status: 'PASSED', checks: [{code: 'fixture-regression', status: 'PASSED', passed: true,
    counts: {reportedTests: 2, passed: 2, failed: 0, skipped: 0}}], metrics: {paidApiCalls: 0, productionWrites: 0}};}

function fixture() {
  const t = setup(['MarketingAgent.js', 'test-console/Config.js', 'test-console/Console.js', 'test-console/Bridge.js']);
  for (const key of Object.keys(t.properties)) delete t.properties[key];
  t.context.PropertiesService.getScriptProperties = () => ({getProperty: k => t.properties[k] ?? null,
    getProperties: () => ({...t.properties}), setProperties: p => Object.assign(t.properties, p)});
  t.context.ScriptApp = {getScriptId: () => config.scriptId};
  t.properties.MOS_DEV_SCRIPT_ID = config.scriptId;t.context.mosInitializeDev();
  const bindings = {scriptId: config.scriptId, PARSER_INPUT_FOLDER:'DEV_INPUT_FOLDER', PARSER_OUTPUT_FOLDER:'DEV_OUTPUT_FOLDER',
    SPREADSHEET_DATA_EXTRACTION:'DEV_EXTRACTION_BOOK', CONTACT_DATABASE_SPREADSHEET_ID:'DEV_CONTACT_DATABASE'};
  Object.assign(t.properties,bindings,{MOS_APPROVED_DEV_RESOURCES:JSON.stringify(bindings),MOS_TEST_BRIDGE_MODE:'QUEUE',
    MOS_TEST_BRIDGE_FOLDER_ID:config.folderId, MOS_SHARED_PROJECT_FOLDER_ID:config.parentId,
    MOS_TEST_BRIDGE_APPROVAL:JSON.stringify({scriptId:config.scriptId,folderId:config.folderId,parentId:config.parentId})});
  const files = new Map(); let reads = 0,writes=0;
  const add = (name, body, description = '', parents = [config.folderId]) => {
    const file = {id:'FILE_'+files.size,name,body,description,parents, getId(){return this.id;},getName(){return this.name;},
      getSize(){return Buffer.byteLength(this.body);},isTrashed:()=>false,getBlob(){return {getDataAsString:()=>this.body};},
      getDescription(){return this.description;},getParents(){return iterator(this.parents.map(id=>({getId:()=>id})));},
      setDescription(value){assert.equal(t.isLocked(),true,'Only controller under script lock may dispatch');this.description=value;writes++;return this;}};
    files.set(file.id,file);return file;
  };
  const folder = {getName:()=> 'MOS DEV Test Bridge',isTrashed:()=>false,getParents:()=>iterator([{getId:()=>config.parentId}]),
    getFiles:()=>iterator([...files.values()]),getFilesByName:name=>iterator([...files.values()].filter(f=>f.name===name)),
    createFile(name,body){assert.equal(t.isLocked(),true);writes++;return add(name,body);}};
  t.context.DriveApp = {getFolderById:id=>{reads++;assert.equal(id,config.folderId);return folder;},
    getFileById:id=>{reads++;return files.get(id);}};
  const heartbeat = id => add('worker-'+id+'.json',JSON.stringify({protocol:1,scriptId:config.scriptId,workerId:id,state:'READY',updatedAt:new t.context.Date().toISOString()}));
  return {...t,c:t.context,files,folder,add,heartbeat,reads:()=>reads,writes:()=>writes};
}

test('Marketing and audio enqueue independently; repeated RPCs reuse the same request', () => {
  const t=fixture();t.heartbeat(WORKER);
  assert.equal(t.c.mosQueueTest('market','quick',JOB).ok,true);
  assert.equal(t.c.mosQueueTest('market','quick',JOB).ok,true);
  assert.equal(t.c.mosQueueTest('audio','full',SECOND).ok,true);
  const jobs=[...t.files.values()].filter(f=>f.name.startsWith('job-'));
  assert.equal(jobs.length,2);assert.equal(JSON.parse(jobs[0].body).workflow,'market');assert.equal(JSON.parse(jobs[1].body).workflow,'audio');
  assert.equal(JSON.parse(jobs[0].description).state,'DISPATCHED');assert.equal(JSON.parse(jobs[1].description).state,'QUEUED');
  assert.equal(t.isLocked(),false);
});
test('document runs suspend fixture polling and queuing before any Drive read or lock',()=>{
  for(const state of ['RUNNING','PAUSED']){
    const t=fixture();t.properties.MOS_DOCUMENT_RUN=JSON.stringify({state});
    t.c.LockService.getScriptLock=()=>{throw Error('fixture dashboard must not acquire the research lock');};
    assert.equal(t.c.mosGetTestDashboard().code,'DOCUMENT_RUN_ACTIVE');
    assert.equal(t.c.mosQueueTest('market','quick',JOB).code,'DOCUMENT_RUN_ACTIVE');
    assert.equal(t.reads(),0);assert.equal(t.writes(),0);
  }
});
test('completed document releases fixture dispatcher; malformed state fails closed',()=>{
  const t=fixture();t.properties.MOS_DOCUMENT_RUN=JSON.stringify({state:'COMPLETE'});
  assert.equal(t.c.mosGetTestDashboard().ready,true);
  const bad=fixture();bad.properties.MOS_DOCUMENT_RUN='broken';
  assert.equal(bad.c.mosGetTestDashboard().code,'DOCUMENT_RUN_ACTIVE');assert.equal(bad.reads(),0);
});
test('multiple workers receive different jobs under the controller lock; polling does not reassign', () => {
  const t=fixture();t.heartbeat(WORKER);t.heartbeat(SECOND);
  t.c.mosQueueTest('market','quick',JOB);t.c.mosQueueTest('audio','full',SECOND);
  const first=t.c.mosGetTestDashboard(),before=t.writes();t.c.mosGetTestDashboard();
  assert.equal(first.jobs.length,2);assert.equal(t.writes(),before);
  const owners=[...t.files.values()].filter(f=>f.name.startsWith('job-')).map(f=>JSON.parse(f.description).workerId);
  assert.equal(new Set(owners).size,2);
});
test('unknown/live workflows, modes and injected commands never touch Drive', () => {
  const t=fixture();
  for(const args of [['runMarketingAgent','quick',JOB],['audio','live',JOB],['audio','full','../../evil']])assert.equal(t.c.mosQueueTest(...args).ok,false);
  assert.equal(t.reads(),0);assert.equal(t.writes(),0);
});
test('disabled live guard or wrong resource binding prevents queue writes', () => {
  for(const mutate of [t=>t.properties.MOS_LIVE_OPERATIONS_ENABLED='true',t=>t.properties.MOS_TEST_BRIDGE_FOLDER_ID='HISTORICAL_FOLDER',t=>t.properties.MOS_TEST_BRIDGE_MODE='DISABLED']){
    const t=fixture();mutate(t);assert.equal(t.c.mosQueueTest('market','quick',JOB).ok,false);assert.equal(t.writes(),0);
  }
});
test('folder outside the approved Capstone parent stays blocked', () => {
  const t=fixture();t.folder.getParents=()=>iterator([{getId:()=> 'OTHER_FOLDER'}]);
  assert.equal(t.c.mosQueueTest('market','quick',JOB).ok,false);assert.equal(t.writes(),0);
});
test('expired duplicate request is not recreated or automatically replayed', () => {
  const t=fixture();t.add('job-'+JOB+'.json',JSON.stringify(request({expiresAt:new Date(0).toISOString()})));
  assert.equal(t.c.mosQueueTest('market','quick',JOB).code,'REQUEST_EXPIRED_OR_INVALID');assert.equal(t.writes(),0);
});
test('results bind to the job and folder, discard secrets and keep count types distinct', () => {
  const t=fixture();t.properties.OPENAI_API_KEY='opaque-private';t.c.mosQueueTest('market','quick',JOB);
  const jobFile=[...t.files.values()].find(f=>f.name.startsWith('job-'));
  const payload=contract.result({...result(),apiKey:'opaque-private',artifacts:[{path:'private-desktop-path'}]},request());
  const saved=t.add('result-'+JOB+'.json',JSON.stringify(payload));jobFile.description=JSON.stringify({state:'PASSED',resultFileId:saved.id});
  const dashboard=t.c.mosGetTestDashboard();assert.equal(dashboard.jobs[0].result.checks[0].counts.reportedTests,2);
  assert.ok(!JSON.stringify(dashboard).includes('opaque-private'));assert.ok(!JSON.stringify(dashboard).includes('private-desktop'));
  saved.parents=['HISTORICAL_FOLDER'];assert.equal(t.c.mosGetTestDashboard().jobs[0].resultError,'RESULT_UNAVAILABLE');
});
test('report validation rejects paid results, false pass claims and mismatched workflows', () => {
  for(const value of [{...result(),metrics:{paidApiCalls:1,productionWrites:0}}, {...result(),workflowId:'local.audio'},
    {...result(),checks:[{code:'x',status:'FAILED',passed:false}]}]) assert.throws(()=>contract.result(value,request()));
});

function workerFixture() {
  const job=request(),file={id:'JOB_FILE',name:'job-'+JOB+'.json',parents:[config.folderId],
    description:JSON.stringify({state:'DISPATCHED',workerId:WORKER})};
  const history=[],outputs=[];
  const drive={read:async()=>job,description:async(id,status)=>{history.push(status);file.description=JSON.stringify(status);},
    create:async(name,body)=>{outputs.push({name,body});return {id:'RESULT_FILE'};}};
  return {job,file,history,outputs,drive};
}
test('worker runs only its assigned job once and publishes a bound structured result', async () => {
  const t=workerFixture();let executions=0;
  const run=async(_,job,progress)=>{executions++;assert.equal(job.command,undefined);progress('market-regression');return result(job);};
  t.job.command='arbitrary shell command';
  assert.equal(await processJob({...t,config,workerId:WORKER,run}),true);
  assert.equal(await processJob({...t,config,workerId:WORKER,run}),false);
  assert.equal(executions,1);assert.equal(t.outputs[0].body.bridgeJobId,JOB);assert.equal(t.history.at(-1).state,'PASSED');
});
test('another worker cannot run the assignment and no worker reclaims RUNNING jobs', async () => {
  const t=workerFixture();const run=()=>{throw Error('must not run');};
  assert.equal(await processJob({...t,config,workerId:SECOND,run}),false);
  t.file.description=JSON.stringify({state:'RUNNING',workerId:WORKER,updatedAt:new Date(0).toISOString()});
  assert.equal(await processJob({...t,config,workerId:WORKER,run}),false);assert.equal(t.history.length,0);
});
test('failed start journaling prevents execution; execution exceptions produce safe failed reports', async () => {
  const t=workerFixture();let executed=false;
  await assert.rejects(()=>processJob({...t,drive:{...t.drive,description:async()=>{throw Error('storage unavailable');}},config,workerId:WORKER,run:()=>{executed=true;}}));
  assert.equal(executed,false);
  await processJob({...t,config,workerId:WORKER,run:async()=>{throw Error('Bearer secret private path');}});
  assert.equal(t.history.at(-1).state,'FAILED');assert.ok(!JSON.stringify(t.outputs).includes('secret'));
});
test('invalid request cannot execute or write; worker configuration requires explicit DEV scope', async () => {
  const t=workerFixture();t.job.workflow='runDJEnrichmentLive';
  await assert.rejects(()=>processJob({...t,config,workerId:WORKER,run:()=>{throw Error('must not execute');}}));assert.equal(t.history.length,0);
  assert.throws(()=>validateConfig({...config,environment:'PROD'}));assert.throws(()=>validateConfig({...config,repoRoot:'relative/path'}));
});
test('worker executes the existing real quick Marketing runner and reads its receipt', async () => {
  const job=request({jobId:randomUUID()}),stages=[];
  const report=await runSuite({...config,repoRoot:path.resolve(__dirname,'..')},job,s=>stages.push(s));
  const checked=contract.result(report,job);
  assert.equal(checked.status,'PASSED');assert.equal(checked.checks[0].counts.failed,0);
  assert.ok(checked.checks[0].counts.reportedTests>0);assert.ok(stages.includes('market-regression'));
  assert.equal(checked.metrics.paidApiCalls,0);
});
