import {test,expect} from '@playwright/test';
const {renderConsole} = require('../../scripts/preview-mos-console.cjs');

test('MLC Excel import blocks bad rows, requires a reviewed batch, and recovers from a bad template', async ({page}) => {
  await page.addInitScript(() => {
    let calls = 0;
    const client = (okay?: Function, fail?: Function): any => ({
      withSuccessHandler: (callback: Function) => client(callback, fail),
      withFailureHandler: (callback: Function) => client(okay, callback),
      mosMlcReadDemo: () => okay?.({configured: false}),
      mosMlcInspectImport: (data: string) => {
        const ready = atob(data) === 'valid';
        okay?.({sheet: 'Works', rowCount: 1, ready, works: [{
          title: 'Fixture song', writerNames: ['Example Writer'], publishers: [],
          sourceRows: [2], issues: ready ? [] : ['Row 2: check publisher IPI.']
        }]});
      },
      mosMlcDownloadImport: (_data: string, _template: string, approved: boolean) => {
        if (!approved || ++calls === 1) fail?.({message: 'Select the verified, unedited template.'});
        else okay?.({name: 'MLC-New-Works.xlsx', base64: 'UEs='});
      }
    });
    (window as any).google = {script: {run: client()}};
  });
  await openView(page, 'mlc');
  await page.getByText('Import a list of works from Excel', {exact: true}).click();
  const picker = page.getByLabel('Excel list of works');
  const file = (data: string) => ({name: 'list.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from(data)});
  const check = page.getByRole('button', {name: 'Check workbook'});
  const download = page.getByRole('button', {name: 'Download MLC workbook'});
  await picker.setInputFiles(file('invalid'));
  await check.click();
  await expect(page.getByText('Row 2: check publisher IPI.')).toBeVisible();
  await expect(download).toBeHidden();
  await picker.setInputFiles(file('valid'));
  await check.click();
  await expect(download).toBeVisible();
  await download.click();
  await expect(page.locator('#mlc-import-download-status')).toContainText('Check the confirmation box');
  await page.locator('#mlc-import-reviewed').check();
  await page.locator('#mlc-import-template').setInputFiles(file('template'));
  await download.click();
  await expect(page.locator('#mlc-import-download-status')).toContainText('Select the verified');
  const downloaded = page.waitForEvent('download');
  await download.click();
  expect((await downloaded).suggestedFilename()).toBe('MLC-New-Works.xlsx');
  await expect(page.getByRole('link', {name: /Open Member Hub/})).toBeVisible();
  await picker.setInputFiles(file('invalid'));
  await expect(download).toBeHidden();
  await expect(page.locator('#mlc-import-reviewed')).not.toBeChecked();
});

async function openView(page: import('@playwright/test').Page, view: string) {
  await page.route('http://localhost/console', route => route.fulfill({
    contentType: 'text/html', body: renderConsole(view)
  }));
  await page.goto('http://localhost/console');
}

test('dark mode follows the system until the operator saves a preference', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openView(page, 'overview');
  const toggle = page.getByRole('checkbox', { name: 'Dark mode' });
  await expect(toggle).toBeChecked();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await toggle.uncheck();
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
});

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
        if (key === 'mosAdvanceDocumentTest' && (window as any).delayBatch) {
          const snapshot = {...run};
          (window as any).finishBatch = () => success?.({ready: true, run: snapshot});
          return;
        }
        if(key==='mosAdvanceDocumentTest')run=run.reviewEachBatch?{...run,state:'PAUSED',contactsResearched:5,code:'BATCH_COMPLETE_REVIEW_BEFORE_CONTINUING'}:{...run,state:'COMPLETE',phase:'COMPLETE',contactsImported:11,eligibleContacts:11,contactsResearched:11,imported:true,archived:true,usage:{requests:12,estimatedUsd:null,unknownUsageRequests:0}};
        const data=key==='mosGetDocumentStatus'||key==='mosStartDocumentTest'||key==='mosAdvanceDocumentTest'||key==='mosControlDocumentTest'?{ready:document,run}:
          key==='mosGetSetupStatus'?{configuration:{ready:true,checks:[]},workflows:[]}:
          key==='mosGetContactReviewQueue'?{canEdit:true,total:1,cards:[{name:'Fixture DJ',campaign:'Fixture campaign',candidates:[
            {id:'fixture',platform:'SoundCloud',status:'PENDING_REVIEW',source:'https://example.test/profile',
              evidence:[{type:'Bio',value:'Fixture alias',status:'Confirmed'}]}]}]}:
          key==='mosGetTestDashboard'?{ready,workerOnline:ready,jobs:[]}:
          key==='mosUploadPickupReport'?{ok:true,duplicate:false,pickup:{enabled:false,queuedCount:4}}:
          key==='mosGetPickupStatus'?{enabled:true,queuedCount:3,storage:{contactsCells:1200,extractionCells:950,
            extractionMs:6200,researchMs:null,archive:{mode:'preview',count:2}}}:
          key==='mosQueueTest'?{ok:true,jobId:args[2],state:'QUEUED'}:{};
        queueMicrotask(()=>success?.(data));
      };
    }});
    (window as any).google={script:{run:client()}};
  },{ready,document,paused});
  await openView(page, 'overview');
  await page.getByRole('button', {name: 'Open reports'}).click();
}
test('report picker and drop zone both require explicit submission to the queue', async ({page}) => {
  await consolePage(page, true);
  const picker = page.getByLabel('Choose report');
  const add = page.getByRole('button', {name:'Add to queue'});
  await expect(add).toBeDisabled();
  await picker.setInputFiles({name:'unsupported.xlsx',mimeType:'application/octet-stream',buffer:Buffer.from('unsupported')});
  await expect(add).toBeDisabled();
  await picker.setInputFiles({name:'picked.csv',mimeType:'text/csv',buffer:Buffer.from('Name,Rating\nFixture DJ,4')});
  await expect(page.locator('#report-selected')).toContainText('picked.csv');
  await add.click();
  await expect(page.locator('#report-upload-message')).toHaveText('Report added to the queue. Daily pickup is off.');
  await expect(page.locator('#pickup-queue')).toHaveText('4 reports waiting');
  await expect(add).toBeDisabled();
  const drop = await page.evaluateHandle(() => {
    const files = new DataTransfer();
    files.items.add(new File([new Uint8Array([0x50, 0x4b, 3, 4])], 'dropped.docx',
      {type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}));
    return files;
  });
  await page.locator('#report-drop').dispatchEvent('drop', {dataTransfer:drop});
  await expect(page.locator('#report-selected')).toContainText('dropped.docx');
  const calls = () => page.evaluate(() => (window as any).testCalls.map((call: {method:string}) => call.method));
  expect((await calls()).filter((method: string) => method === 'mosUploadPickupReport')).toHaveLength(1);
  await add.click();
  await expect(add).toBeDisabled();
  await expect(page.locator('#report-upload-message')).toHaveText('Report added to the queue. Daily pickup is off.');
  const methods = await calls();
  expect(methods.filter((method: string) => method === 'mosUploadPickupReport')).toHaveLength(2);
  const payloads = await page.evaluate(() => (window as any).testCalls.filter(
    (call: {method:string}) => call.method === 'mosUploadPickupReport').map(
      (call: {args:unknown[]}) => call.args[0]));
  expect(payloads).toEqual([
    {name: 'picked.csv', base64: Buffer.from('Name,Rating\nFixture DJ,4').toString('base64')},
    {name: 'dropped.docx', base64: Buffer.from([0x50, 0x4b, 3, 4]).toString('base64')}
  ]);
  expect(methods).not.toContain('mosSetDailyPickup');
  expect(methods).not.toContain('mosStartDocumentTest');
});

test('contact cards show evidence and save a decision with the operator note', async ({page}) => {
  await consolePage(page, true);
  await page.getByText('Contact review', {exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Fixture DJ'})).toBeVisible();
  await page.getByText('SoundCloud · Awaiting review', {exact:true}).click();
  await expect(page.getByText('Bio · Fixture alias · Confirmed')).toBeVisible();
  await page.getByLabel('Decision note').fill('Confirmed the alias.');
  await page.getByRole('button', {name: 'Approve', exact:true}).click();
  await expect.poll(() => page.evaluate(() => (window as any).testCalls.find(
    (call: {method:string}) => call.method === 'mosReviewContactCandidate')?.args
  )).toEqual(['fixture', 'APPROVE', 'Confirmed the alias.']);
});
test('report pickup shows the waiting count',async({page})=>{
  await consolePage(page,true);
  await expect(page.locator('#pickup-queue')).toHaveText('3 reports waiting');
  await expect(page.locator('#pickup-storage')).toContainText('Contacts 1,200');
  await expect(page.locator('#pickup-storage')).toContainText('2 eligible for archive');
  await expect(page.getByRole('heading',{name:'Prepare another document demo'})).toHaveCount(0);
});

test('navigation keeps filenames private and avoids duplicate polling', async ({page}) => {
  await consolePage(page, true, true, true);
  await page.getByRole('button', {name: 'Overview', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Overview'})).toBeFocused();
  await expect(page.locator('#overview')).not.toContainText('real.pdf');
  await expect(page.locator('#queue-summary')).toContainText('3 waiting');
  await page.evaluate(() => (window as any).testIntervals.forEach((tick: Function) => tick()));
  const methods = await page.evaluate(() => (window as any).testCalls.map((call: any) => call.method));
  expect(methods.sort()).toEqual(['mosGetDocumentStatus', 'mosGetPickupStatus']);
});

test('compact screens can return to Overview without reopening the menu', async ({page}) => {
  await page.setViewportSize({width: 375, height: 760});
  await consolePage(page, true, true);
  const back = page.getByRole('button', {name: 'Back to Overview'});
  await back.click();
  await expect(page.getByRole('heading', {name: 'Overview'})).toBeFocused();
  await expect(back).toBeHidden();
  await page.getByRole('button', {name: 'Open works'}).click();
  await back.click();
  await page.getByRole('button', {name: 'Menu'}).click();
  await page.getByRole('button', {name: 'Developer tools'}).click();
  await back.click();
  await expect(page.getByRole('heading', {name: 'Overview'})).toBeFocused();
});

test('a late manual batch cannot undo cancellation after navigating away and back', async ({page}) => {
  await consolePage(page, true, true);
  await page.evaluate(() => { (window as any).delayBatch = true; });
  page.on('dialog', dialog => dialog.accept());
  await page.locator('#document-start').click();
  await expect(page.locator('#document-pause')).toBeVisible();
  await expect(page.locator('#contact-review')).toBeHidden();
  await expect(page.locator('#contact-review-wait')).toBeVisible();
  await page.getByRole('button', {name: 'Overview', exact: true}).click();
  await page.getByRole('button', {name: 'Open reports'}).click();
  await page.locator('#document-cancel').click();
  await expect(page.locator('#report-state')).toHaveText('Cancelled');
  await expect(page.locator('#contact-review')).toBeVisible();
  await page.evaluate(() => (window as any).finishBatch());
  await expect(page.locator('#report-state')).toHaveText('Cancelled');
  await expect(page.locator('#document-resume')).toBeHidden();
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
  await expect(page.locator('#document-resume')).toBeHidden();
  await expect(page.locator('#document-cancel')).toBeHidden();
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
          works: [{title:'Fictional Example', writerNames:['Avery Example'], lookup:ready?'NEW_CONFIRMED':'AMBIGUOUS',
            recordingCount:2, controlledShare:25, issues:ready?[]:['Resolve the lookup.'],
            exportRows:ready?[[], []]:[]},
          {title:'Fictional Existing Work', writerNames:['Morgan Fixture'], lookup:'EXISTING', songCode:'TESTCODE',
            recordingCount:1, issues:['Review the existing claim.'], exportRows:[]}]});
      });
    }});
    (window as any).google = {script:{run:client()}};
  });
  await openView(page, 'mlc');
  await page.getByRole('button',{name:'Create example Sheet'}).click();
  await expect(page.getByRole('link',{name:'Open example Sheet'})).toHaveAttribute('href', /spreadsheets\/d\/test/);
  await expect(page.locator('#count')).toContainText('1 of 2 works ready');
  await page.getByRole('button',{name:'Review existing works'}).click();
  await page.getByRole('searchbox',{name:'Filter by title or writer'}).fill('Morgan');
  await expect(page.getByText('Fictional Existing Work')).toBeVisible();
  await expect(page.getByText('TESTCODE')).toBeVisible();
  await expect(page.getByRole('button',{name:'Download test workbook'})).toBeHidden();
  await page.getByRole('button',{name:'Prepare new registrations'}).click();
  await page.getByRole('searchbox',{name:'Filter by title or writer'}).fill('Avery');
  await expect(page.getByText('Fictional Example')).toBeVisible();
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
  await page.getByRole('button', {name: 'Developer tools'}).click();
  await expect(page.locator('#market')).toBeEnabled();await expect(page.locator('#audio')).toBeEnabled();
  await page.locator('#mode').selectOption('full');await page.locator('#market').click();
  await expect(page.locator('#message')).toHaveText('Test request saved. Progress will update below.');
  await page.locator('#mode').selectOption('quick');await page.locator('#audio').click();
  const calls=await page.evaluate(()=>(window as any).testCalls.filter((c:any)=>c.method==='mosQueueTest'));
  expect(calls.map((c:any)=>c.args.slice(0,2))).toEqual([['market','full'],['audio','quick']]);
  expect(calls[0].args[2]).not.toBe(calls[1].args[2]);
  await expect(page.locator('#developer')).toContainText('Production Mediabase submissions remain disabled');
});

test('real document button requires consent and runs the document controller, not the fixture queue',async({page})=>{
  await consolePage(page,false,true);
  await expect(page.locator('#document-start')).toBeEnabled();
  const before=await page.evaluate(()=>(window as any).testCalls.filter((c:any)=>c.method==='mosAdvanceDocumentTest'||c.method==='mosStartDocumentTest'));
  expect(before).toHaveLength(0);
  page.once('dialog',d=>d.accept());await page.locator('#document-start').click();
  await expect(page.locator('#progress-count')).toContainText('11 / 11');
  await expect(page.locator('#report-state')).toHaveText('Complete');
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
  await page.getByRole('button', {name: 'Developer tools'}).click();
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
  await consolePage(page,true,true,true);await expect(page.locator('#metrics')).toContainText('Contacts imported194');
  await page.getByRole('button', {name: 'Developer tools'}).click();
  await page.evaluate(()=>(window as any).testIntervals.forEach((fn:Function)=>fn()));
  await expect(page.locator('#worker')).toHaveText('Fixture dispatcher suspended while the document run is unfinished.');
  const calls=await page.evaluate(()=>(window as any).testCalls.filter((c:any)=>c.method==='mosGetTestDashboard'||c.method==='mosAdvanceDocumentTest'));
  expect(calls).toHaveLength(0);
});


test('real audio entry opens a local page without dispatching a fixture job', async ({page}) => {
  await consolePage(page, false);
  await page.getByRole('button', {name: 'Developer tools'}).click();
  await expect(page.locator('#audio-intake')).toHaveAttribute('href', 'http://127.0.0.1:4318/#from-console?console=http%3A%2F%2F127.0.0.1%3A4319%2F');
  await expect(page.locator('#audio-intake')).toHaveAttribute('target', '_top');
  await expect(page.locator('#audio')).toBeDisabled();
  const calls = await page.evaluate(() =>
    (window as any).testCalls.filter((c:any) => c.method === 'mosQueueTest')
  );
  expect(calls).toHaveLength(0);
});

test('desktop navigation keeps an unreachable audio helper inside the console', async ({page}) => {
  await consolePage(page, true);
  await expect(page.locator('#back-overview')).toBeHidden();
  await page.route('http://127.0.0.1:4318/ready', route => route.abort());
  await page.locator('#audio-intake').click();
  await expect(page.locator('#audio-message')).toContainText('start MOS Audio Intake');
  await expect(page.locator('#audio-direct')).toBeVisible();
  await expect(page.locator('#reports')).toBeVisible();
  await page.getByRole('button', {name: 'Overview', exact: true}).click();
  await expect(page.locator('#audio-help')).toBeHidden();
  await expect(page.locator('#back-overview')).toBeHidden();
});
