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
        if(key==='mosControlDocumentTest'){
          const state=args[0]==='cancel'?'CANCELLED':args[0]==='resume'?'RUNNING':'PAUSED';
          run={...run,state,code:state==='CANCELLED'?'DOCUMENT_CANCELLED_BY_USER':''};
        }
        if(key==='mosAdvanceDocumentTest')run=run.reviewEachBatch?{...run,state:'PAUSED',contactsResearched:5,code:'BATCH_COMPLETE_REVIEW_BEFORE_CONTINUING'}:{...run,state:'COMPLETE',phase:'COMPLETE',contactsImported:11,eligibleContacts:11,contactsResearched:11,imported:true,archived:true,usage:{requests:12,estimatedUsd:null,unknownUsageRequests:0}};
        const data=key==='mosGetDocumentStatus'||key==='mosStartDocumentTest'||key==='mosAdvanceDocumentTest'||key==='mosControlDocumentTest'?{ready:document,run}:
          key==='mosGetSetupStatus'?{configuration:{ready:true,checks:[]},workflows:[]}:
          key==='mosGetTestDashboard'?{ready,workerOnline:ready,jobs:[]}:
          key==='mosGetPickupStatus'?{enabled:true,queuedCount:3,storage:{contactsCells:1200,extractionCells:950,
            extractionMs:6200,researchMs:null,archive:{mode:'preview',count:2}}}:
          key==='mosQueueTest'?{ok:true,jobId:args[2],state:'QUEUED'}:{};
        queueMicrotask(()=>success?.(data));
      };
    }});
    (window as any).google={script:{run:client()}};
  },{ready,document,paused});
  await page.goto(pathToFileURL(resolve(__dirname,'../../test-console/Index.html')).href);
}
test('report pickup shows the waiting count',async({page})=>{
  await consolePage(page,true);
  await expect(page.locator('#pickup-queue')).toHaveText('3 reports waiting');
  await expect(page.locator('#pickup-storage')).toContainText('Contacts 1,200');
  await expect(page.locator('#pickup-storage')).toContainText('2 eligible for archive');
  await expect(page.getByRole('heading',{name:'Prepare another document demo'})).toHaveCount(0);
});

test('cancel confirms the report and removes its resume action', async ({page}) => {
  await consolePage(page, true, true, true);
  const cancel = page.getByRole('button', {name: 'Cancel report'});
  page.once('dialog', dialog => dialog.dismiss());
  await cancel.click();
  await expect(cancel).toBeEnabled();
  page.once('dialog', dialog => dialog.accept());
  await cancel.click();
  await expect(page.locator('#document-status')).toContainText('Cancelled. Saved results are kept.');
  await expect(page.getByRole('button', {name: 'Continue next batch'})).toBeDisabled();
  await expect(cancel).toBeDisabled();
  const calls = await page.evaluate(() => (window as any).testCalls.filter((call: any) => call.method === 'mosControlDocumentTest'));
  expect(calls).toEqual([{method: 'mosControlDocumentTest', args: ['cancel', 'document-run']}]);
});

test('MLC demo creates the linked example and downloads only when an approved batch is available', async ({page}) => {
  await page.addInitScript(() => {
    let connected = false;
    let ready = true;
    (window as any).setMlcReady = (value: boolean) => { ready = value; };
    const client = (done?: Function): any => new Proxy({}, {get(_, name) {
      if (name === 'withSuccessHandler') return (callback: Function) => client(callback);
      if (name === 'withFailureHandler') return () => client(done);
      return () => queueMicrotask(() => {
        if (name === 'mosMlcSetupDemo') connected = true;
        if (name === 'mosMlcDownloadDemo') {
          done?.({name:'MLC-DEV-DO-NOT-UPLOAD.xlsx', base64:'UEs=', rows:2});
          return;
        }
        done?.({configured:connected, sheetUrl:'https://docs.google.com/spreadsheets/d/test',
          works: [{title:'Fictional Example', lookup:ready?'NEW_CONFIRMED':'AMBIGUOUS',
            recordingCount:2, controlledShare:25, issues:ready?[]:['Resolve the lookup.'],
            exportRows:ready?[[], []]:[]}]});
      });
    }});
    (window as any).google = {script:{run:client()}};
  });
  await page.goto(pathToFileURL(resolve(__dirname,'../../test-console/MlcDevPage.html')).href);
  await page.getByRole('button',{name:'Create example Sheet'}).click();
  await expect(page.getByRole('link',{name:'Open example Sheet'})).toHaveAttribute('href', /spreadsheets\/d\/test/);
  await expect(page.locator('#count')).toContainText('1 of 1 works ready');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button',{name:'Download test workbook'}).click();
  expect((await downloadPromise).suggestedFilename()).toBe('MLC-DEV-DO-NOT-UPLOAD.xlsx');
  await page.evaluate(() => (window as any).setMlcReady(false));
  await page.getByRole('button',{name:'Refresh from Sheet'}).click();
  await expect(page.getByText('Resolve the lookup.')).toBeVisible();
  await expect(page.getByRole('button',{name:'Download test workbook'})).toBeDisabled();
});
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
  await expect(page.locator('#document-status')).toContainText('11 / 11 eligible contacts processed');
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


test('real audio entry opens a local page without dispatching a fixture job', async ({page}) => {
  await consolePage(page, false);
  await page.getByText('Developer regression checks (fixtures)', {exact:true}).click();
  await expect(page.locator('#audio-intake')).toHaveAttribute('href', 'http://127.0.0.1:4318/#from-console');
  await expect(page.locator('#audio-intake')).toHaveAttribute('target', '_top');
  await expect(page.locator('#audio')).toBeDisabled();
  const calls = await page.evaluate(() =>
    (window as any).testCalls.filter((c:any) => c.method === 'mosQueueTest')
  );
  expect(calls).toHaveLength(0);
});
