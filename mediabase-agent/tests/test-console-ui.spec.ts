import {test,expect} from '@playwright/test';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

async function consolePage(page: import('@playwright/test').Page, ready: boolean, document = false, paused = false) {
  await page.addInitScript(({ready,document,paused})=>{
    (window as any).testCalls=[];
    (window as any).testIntervals=[];
    window.setInterval=((callback:Function)=>{(window as any).testIntervals.push(callback);return (window as any).testIntervals.length;}) as any;
    let run:any=paused?{runId:'document-run',documentName:'real.pdf',state:'PAUSED',phase:'RESEARCH',reviewEachBatch:true,contactsImported:194,eligibleContacts:187,excludedContacts:7,contactsResearched:0,platformJobs:0,candidates:0,usage:{requests:0,estimatedUsd:null},busy:false}:null;
    const client=(success?:Function,failure?:Function):any=>new Proxy({}, {get(_,key){
      if(key==='withSuccessHandler')return (cb:Function)=>client(cb,failure);
      if(key==='withFailureHandler')return (cb:Function)=>client(success,cb);
      return (...args:unknown[])=>{
        (window as any).testCalls.push({method:key,args});
        if(key==='mosStartDocumentTest')run={runId:'document-run',documentName:'real.pdf',state:'RUNNING',phase:'EXTRACTION',contactsImported:0,eligibleContacts:0,excludedContacts:0,contactsResearched:0,platformJobs:0,candidates:0,usage:{requests:0,estimatedUsd:null},busy:false};
        if(key==='mosControlDocumentTest')run={...run,state:args[0]==='resume'?'RUNNING':'PAUSED'};
        if(key==='mosAdvanceDocumentTest')run=run.reviewEachBatch?{...run,state:'PAUSED',contactsResearched:5,code:'BATCH_COMPLETE_REVIEW_BEFORE_CONTINUING'}:{...run,state:'COMPLETE',phase:'COMPLETE',contactsImported:11,eligibleContacts:11,contactsResearched:11,imported:true,archived:true,usage:{requests:12,estimatedUsd:null,unknownUsageRequests:0}};
        if(key==='mosPrepareNextDocument')run=null;
        const data=key==='mosPrepareNextDocument'?{ok:true,code:'NEXT_DOCUMENT_READY'}:
          key==='mosGetNextDocumentSetup'?{ok:true,canPrepare:true}:
          key==='mosGetDocumentStatus'||key==='mosStartDocumentTest'||key==='mosAdvanceDocumentTest'||key==='mosControlDocumentTest'?{ready:document,run}:
          key==='mosGetSetupStatus'?{configuration:{ready:true,checks:[]},workflows:[]}:
          key==='mosGetTestDashboard'?{ready,workerOnline:ready,jobs:[]}:
          key==='mosQueueTest'?{ok:true,jobId:args[2],state:'QUEUED'}:{};
        queueMicrotask(()=>success?.(data));
      };
    }});
    (window as any).google={script:{run:client()}};
  },{ready,document,paused});
  await page.goto(pathToFileURL(resolve(__dirname,'../../test-console/Index.html')).href);
}
test('independent service buttons send the selected suite and mode to the queue',async({page})=>{
  await consolePage(page,true);
  await page.getByText('Developer regression checks (fixtures)',{exact:true}).click();
  await expect(page.locator('#market')).toBeEnabled();await expect(page.locator('#audio')).toBeEnabled();
  await page.locator('#mode').selectOption('full');await page.locator('#market').click();
  await expect(page.locator('#message')).toHaveText('Test request saved. Progress will update below.');
  await page.locator('#mode').selectOption('quick');await page.locator('#audio').click();
  const calls=await page.evaluate(()=>(window as any).testCalls.filter((c:any)=>c.method==='mosQueueTest'));
  expect(calls.map((c:any)=>c.args.slice(0,2))).toEqual([['market','full'],['audio','quick']]);
  expect(calls[0].args[2]).not.toBe(calls[1].args[2]);
  await expect(page.locator('.notice')).toContainText('production Mediabase submissions remain disabled');
});

test('real document button requires consent and runs the document controller, not the fixture queue',async({page})=>{
  await consolePage(page,false,true);
  await expect(page.locator('#document-start')).toBeEnabled();
  const before=await page.evaluate(()=>(window as any).testCalls.filter((c:any)=>c.method==='mosAdvanceDocumentTest'||c.method==='mosStartDocumentTest'));
  expect(before).toHaveLength(0);
  page.once('dialog',d=>d.accept());await page.locator('#document-start').click();
  await expect(page.locator('#document-status')).toContainText('11 / 11 eligible contacts researched');
  await expect(page.locator('#document-status')).toContainText('COMPLETE');
  await expect(page.locator('#document-usage')).toContainText('Unavailable');
  const calls=await page.evaluate(()=>(window as any).testCalls.filter((c:any)=>['mosQueueTest','mosAdvanceDocumentTest'].includes(c.method)));
  expect(calls.map((c:any)=>c.method)).toEqual(['mosAdvanceDocumentTest']);
});

test('declining the uncapped run confirmation performs no paid workflow dispatch',async({page})=>{
  await consolePage(page,false,true);await expect(page.locator('#document-start')).toBeEnabled();
  page.once('dialog',d=>d.dismiss());await page.locator('#document-start').click();
  const calls=await page.evaluate(()=>(window as any).testCalls.filter((c:any)=>c.method==='mosStartDocumentTest'||c.method==='mosAdvanceDocumentTest'));
  expect(calls).toHaveLength(0);
});
test('unconfigured bridge keeps both service buttons disabled with setup guidance',async({page})=>{
  await consolePage(page,false);
  await page.getByText('Developer regression checks (fixtures)',{exact:true}).click();
  await expect(page.locator('#worker')).toHaveText('Bridge setup or authorization required.');
  await expect(page.locator('#market')).toBeDisabled();await expect(page.locator('#audio')).toBeDisabled();
  const calls=await page.evaluate(()=>(window as any).testCalls.filter((c:any)=>c.method==='mosQueueTest'));
  expect(calls).toHaveLength(0);
});

test('hidden fixture panels do not poll the dispatcher, including timer ticks',async({page})=>{
  await consolePage(page,true,true);await expect(page.locator('#document-start')).toBeEnabled();
  await page.evaluate(()=>(window as any).testIntervals.forEach((fn:Function)=>fn()));
  const calls=await page.evaluate(()=>(window as any).testCalls.filter((c:any)=>c.method==='mosGetTestDashboard'));
  expect(calls).toHaveLength(0);
});
test('unfinished document suppresses fixture polling even when its panel is opened',async({page})=>{
  await consolePage(page,true,true,true);await expect(page.locator('#document-status')).toContainText('194 contacts imported');
  await page.getByText('Developer regression checks (fixtures)',{exact:true}).click();
  await page.evaluate(()=>(window as any).testIntervals.forEach((fn:Function)=>fn()));
  await expect(page.locator('#worker')).toHaveText('Fixture dispatcher suspended while the document run is unfinished.');
  const calls=await page.evaluate(()=>(window as any).testCalls.filter((c:any)=>c.method==='mosGetTestDashboard'||c.method==='mosAdvanceDocumentTest'));
  expect(calls).toHaveLength(0);
});

test('next-document setup sends spreadsheet links without starting paid work',async({page})=>{
  await consolePage(page,false,true);
  await page.locator('#next-extraction').fill('https://docs.google.com/spreadsheets/d/NEW_EXTRACTION_BOOK/edit');
  await page.locator('#next-contacts').fill('https://docs.google.com/spreadsheets/d/NEW_CONTACTS_BOOK/edit');
  page.once('dialog',d=>d.accept());await page.locator('#next-document').click();
  await expect(page.locator('#next-document-status')).toContainText('No paid work has started');
  const calls=await page.evaluate(()=>(window as any).testCalls);
  const setup=calls.find((c:any)=>c.method==='mosPrepareNextDocument');
  expect(setup.args[0]).toContain('NEW_EXTRACTION_BOOK');expect(setup.args[1]).toContain('NEW_CONTACTS_BOOK');
  expect(setup.args[3]).toBe('PREPARE_NEW_RUN');
  expect(calls.some((c:any)=>['mosStartDocumentTest','mosAdvanceDocumentTest'].includes(c.method))).toBe(false);
});
test('declining next-document setup leaves configuration alone',async({page})=>{
  await consolePage(page,false,true);page.once('dialog',d=>d.dismiss());
  await page.locator('#next-document').click();
  expect(await page.evaluate(()=>(window as any).testCalls.some((c:any)=>c.method==='mosPrepareNextDocument'))).toBe(false);
});
test('demo stops after a five-contact batch until the operator continues',async({page})=>{
  await consolePage(page,true,true,true);
  await expect(page.locator('#document-resume')).toHaveText('Continue next batch');
  await page.locator('#document-resume').click();
  await expect(page.locator('#document-status')).toContainText('5 / 187');
  await expect(page.locator('#document-status')).toContainText('PAUSED');
  await page.evaluate(()=>(window as any).testIntervals.forEach((fn:Function)=>fn()));
  expect(await page.evaluate(()=>(window as any).testCalls.filter((c:any)=>c.method==='mosAdvanceDocumentTest').length)).toBe(1);
});
