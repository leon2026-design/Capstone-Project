// Injected only by preview-mos-console.cjs. All mutable state lives in this tab.
(() => {
  const params = new URLSearchParams(location.search);
  const scenario = params.get('scenario') || 'queue';
  const sheetUrl = 'https://docs.google.com/spreadsheets/d/preview/';
  let connected = scenario !== 'disconnected';
  let unavailable = scenario === 'error';
  const queue = {
    enabled: scenario !== 'idle', queuedCount: scenario === 'idle' ? 0 : 2,
    message: '', lastResult: 'Report complete.',
    storage: {contactsCells: 24500, extractionCells: 9800, extractionMs: 6100, researchMs: 12100,
      needsAttention: scenario === 'error', archive: {mode: 'preview', count: 8}}
  };
  if (scenario === 'queue') queue.attention = {count: 1, token: 'held-example', code: 'QUEUED_PDF_MOVED_OR_CHANGED'};
  function newRun(phase) {
    const research = phase === 'RESEARCH';
    return {
      runId: crypto.randomUUID(), state: 'RUNNING', phase, scheduled: false, busy: false,
      contactsImported: research ? 27 : 0, eligibleContacts: research ? 25 : 0,
      excludedContacts: research ? 2 : 0, contactsResearched: research ? 10 : 0,
      candidates: research ? 3 : 0, platformJobs: research ? 12 : 0,
      imported: research, archived: research, sectionsDone: research ? 3 : 0, sectionsTotal: 3,
      contactsUrl: sheetUrl + 'contacts', extractionUrl: sheetUrl + 'extraction',
      usage: {requests: research ? 6 : 0, inputTokens: 1200, outputTokens: 320, reasoningTokens: 50,
        estimatedUsd: null, unknownUsageRequests: 0, webSearchCalls: 2}
    };
  }
  let run = null;
  if (['paused', 'review', 'scheduled', 'complete', 'cancelled'].includes(scenario)) {
    run = newRun('RESEARCH');
    if (scenario === 'scheduled') run.scheduled = true;
    if (scenario === 'paused') Object.assign(run, {state: 'PAUSED', code: 'PAUSED_BY_USER'});
    if (scenario === 'review') Object.assign(run, {state: 'PAUSED', reviewEachBatch: true, code: 'BATCH_COMPLETE_REVIEW_BEFORE_CONTINUING'});
    if (scenario === 'complete') Object.assign(run, {state: 'COMPLETE', phase: 'COMPLETE', contactsResearched: 25, code: 'RESEARCH_COMPLETE_HUMAN_REVIEW_REQUIRED'});
    if (scenario === 'cancelled') Object.assign(run, {state: 'CANCELLED', code: 'DOCUMENT_CANCELLED_BY_USER'});
  }
  const snapshot = () => ({ready: true, run, settings: {reviewEachBatch: false}});
  function advance() {
    if (run?.state !== 'RUNNING') return snapshot();
    run.usage.requests++;
    if (run.phase === 'EXTRACTION') {
      if (++run.sectionsDone === run.sectionsTotal) {
        Object.assign(run, {phase: 'RESEARCH', imported: true, archived: true, contactsImported: 27, eligibleContacts: 25, excludedContacts: 2});
      }
    } else {
      run.contactsResearched += 5;
      run.candidates += 2;
      run.platformJobs += 5;
      if (run.contactsResearched >= run.eligibleContacts) {
        Object.assign(run, {state: 'COMPLETE', phase: 'COMPLETE', code: 'RESEARCH_COMPLETE_HUMAN_REVIEW_REQUIRED'});
      } else if (run.reviewEachBatch) {
        Object.assign(run, {state: 'PAUSED', code: 'BATCH_COMPLETE_REVIEW_BEFORE_CONTINUING'});
      }
    }
    return snapshot();
  }
  const online = scenario !== 'offline';
  const jobs = [];
  function fixtureJob(workflow, mode, jobId) {
    const job = {workflow, mode, jobId, createdAt: new Date().toISOString(), state: 'QUEUED', stage: 'WAITING_FOR_WORKER'};
    jobs.unshift(job);
    if (online) {
      setTimeout(() => Object.assign(job, {state: 'RUNNING', stage: 'CHECKING_FIXTURES'}), 1500);
      setTimeout(() => Object.assign(job, {state: 'PASSED', stage: 'FINISHED', result: {
        checks: (workflow === 'integrated' ? ['market', 'audio'] : [workflow]).map(code => ({
          code, status: 'PASSED', counts: {uniqueCases: 12, executions: 12, passed: 12, failed: 0, skipped: 0}
        }))
      }}), 18000);
    }
    return {ok: true, jobId, state: 'QUEUED'};
  }
  const api = {
    mosGetDocumentStatus() {
      if (unavailable) {
        unavailable = false;
        throw Error('Simulated interruption');
      }
      return run?.scheduled ? advance() : snapshot();
    },
    mosStartDocumentTest() {
      run ||= newRun('EXTRACTION');
      return snapshot();
    },
    mosAdvanceDocumentTest: advance,
    mosControlDocumentTest(action) {
      run.state = {pause: 'PAUSED', resume: 'RUNNING', cancel: 'CANCELLED'}[action];
      run.code = action === 'pause' ? 'PAUSED_BY_USER' : '';
      return snapshot();
    },
    mosGetPickupStatus: () => queue,
    mosSetDailyPickup(enabled) {
      queue.enabled = enabled;
      queue.message = enabled ? 'Waiting for the daily pickup.' : 'A batch already running can finish.';
      return queue;
    },
    mosRetryPickupReport(token) {
      if (!queue.enabled || token !== queue.attention?.token) throw Error('Refresh queue before retrying.');
      delete queue.attention;
      queue.queuedCount++;
      return queue;
    },
    mosMlcReadDemo: () => ({configured: connected, sheetUrl: connected ? sheetUrl + 'works' : '',
      works: scenario === 'ineligible' ? fixtures.ineligible : fixtures.works}),
    mosMlcSetupDemo() {
      connected = true;
      return api.mosMlcReadDemo();
    },
    mosMlcDownloadDemo() {
      if (!connected || scenario === 'ineligible') throw Error('No approved rows');
      return fixtures.file;
    },
    mosGetSetupStatus: () => ({configuration: {ready: true, checks: [{ok: true, code: 'DEMO_CONFIGURATION'}]}, workflows: fixtures.workflows}),
    mosGetTestDashboard: () => ({ready: true, workerOnline: online, jobs}),
    mosQueueTest: fixtureJob,
    mosRunWorkflow: workflowId => ({workflowId, status: 'PASSED', metrics: {apiCalls: 0, resourceWrites: 0, inputEvents: 3, uniqueEvents: 2}})
  };

  // Simulate the Apps Script callback chain and return a fresh copy of each response to the preview.
  function client(success, failure) {
    return new Proxy({}, {get(_, method) {
      if (method === 'withSuccessHandler') return callback => client(callback, failure);
      if (method === 'withFailureHandler') return callback => client(success, callback);
      return (...args) => setTimeout(() => {
        try { success(structuredClone(api[method](...args))); }
        catch (error) { failure(error); }
      }, method === 'mosAdvanceDocumentTest' ? 1500 : 250);
    }});
  }
  window.google = {script: {run: client()}};
  function addScenarioPicker() {
    const label = document.createElement('label');
    label.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;margin:16px 10px 0;color:#555f6b;font-size:12px';
    label.textContent = 'Mock preview';
    const select = document.createElement('select');
    select.style.cssText = 'min-height:32px;padding:4px 8px;font-size:12px;flex:1';
    const options = {
      queue: 'Queued + held', idle: 'Manual start', scheduled: 'Scheduled research', paused: 'Paused',
      review: 'Batch review', complete: 'Complete', cancelled: 'Cancelled', error: 'Connection error',
      disconnected: 'MLC disconnected', ineligible: 'MLC ineligible', offline: 'Worker offline'
    };
    for (const [value, name] of Object.entries(options)) select.add(new Option(name, value, false, scenario === value));
    select.onchange = () => {
      const current = document.querySelector('nav [aria-current]').dataset.view;
      const view = ['disconnected', 'ineligible'].includes(select.value) ? 'mlc' : select.value === 'offline' ? 'developer'
        : current === 'overview' && select.value === 'queue' ? current : 'reports';
      location.search = new URLSearchParams({controls: '1', scenario: select.value, workflow: view});
    };
    label.append(select);
    document.querySelector('aside').append(label);
  }
  document.addEventListener('DOMContentLoaded', () => {
    if (params.get('controls') === '1') addScenarioPicker();
    document.addEventListener('click', event => {
      const link = event.target.closest('a');
      if (!link?.href.startsWith(sheetUrl)) return;
      event.preventDefault();
      const dialog = document.createElement('dialog');
      const close = document.createElement('button');
      close.textContent = 'Close';
      close.onclick = () => dialog.close();
      dialog.onclose = () => dialog.remove();
      const content = document.createElement('pre');
      content.textContent = link.id === 'sheet' ? api.mosMlcReadDemo().works.map(work => work.title + ' · ' + work.lookup).join('\n')
        : 'Fictional ' + link.id + ' spreadsheet · ' + run.contactsImported + ' contacts imported';
      dialog.append('Mock Sheet', content, close);
      document.body.append(dialog);
      dialog.showModal();
    });
  });
})();
