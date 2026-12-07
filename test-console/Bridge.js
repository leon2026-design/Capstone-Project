/** Shared wire contract: only fixed, offline test suites. Never accepts commands or paths. */
const MOS_BRIDGE = (() => {
  const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
  const workflows = ['market', 'audio', 'integrated'];
  const modes = ['quick', 'full'];
  const states = ['QUEUED', 'DISPATCHED', 'RUNNING', 'PASSED', 'FAILED', 'PARTIAL', 'BLOCKED'];
  function job(value, scriptId, now) {
    if (!value || value.protocol !== 1 || value.kind !== 'fixture-tests' || !uuid(value.jobId) ||
      value.scriptId !== scriptId || !workflows.includes(value.workflow) || !modes.includes(value.mode) ||
      !Number.isFinite(Date.parse(value.createdAt)) || !Number.isFinite(Date.parse(value.expiresAt)) ||
      Date.parse(value.createdAt) > now + 120000 || Date.parse(value.expiresAt) < now ||
      Date.parse(value.expiresAt) - Date.parse(value.createdAt) > 86400000) throw Error('INVALID_TEST_JOB');
    return {protocol: 1, kind: 'fixture-tests', jobId: value.jobId, scriptId,
      workflow: value.workflow, mode: value.mode, createdAt: value.createdAt, expiresAt: value.expiresAt};
  }
  function result(value, request) {
    if (!value || value.schemaVersion !== '1' || value.workflowId !== 'local.' + request.workflow ||
      value.mode !== 'offline' || value.testMode !== request.mode || !uuid(value.runId) ||
      !['PASSED', 'FAILED', 'BLOCKED'].includes(value.status) || !Array.isArray(value.checks) ||
      !value.checks.length || value.checks.length > 30 || value.metrics?.paidApiCalls !== 0 ||
      value.metrics?.productionWrites !== 0) throw Error('INVALID_TEST_RESULT');
    const checks = value.checks.map(c => {
      if (!c || !/^[a-z0-9_.-]{1,80}$/i.test(c.code) || !['PASSED', 'FAILED', 'BLOCKED'].includes(c.status) ||
        c.passed !== (c.status === 'PASSED')) throw Error('INVALID_TEST_RESULT');
      const counts = {};
      for (const key of ['reportedTests', 'uniqueCases', 'executions', 'passed', 'failed', 'skipped', 'flaky']) {
        if (c.counts?.[key] !== undefined) {
          if (!Number.isSafeInteger(c.counts[key]) || c.counts[key] < 0 || c.counts[key] > 10000000) throw Error('INVALID_TEST_RESULT');
          counts[key] = c.counts[key];
        }
      }
      return {code: c.code, status: c.status, passed: c.passed, counts, method: 'fixtures / local mock'};
    });
    const failed = checks.some(c => c.status === 'FAILED');
    if (failed !== (value.status === 'FAILED') || value.status === 'PASSED' && checks.some(c => !c.passed)) throw Error('INVALID_TEST_RESULT');
    return {schemaVersion: '1', bridgeJobId: request.jobId, runId: value.runId, workflowId: value.workflowId, mode: 'offline',
      testMode: request.mode, status: value.status, checks, metrics: {paidApiCalls: 0, productionWrites: 0},
      connections: request.workflow === 'integrated' ? [{id: 'market-to-audio', status: 'NOT_IMPLEMENTED'}] : []};
  }
  return {uuid, workflows, modes, states, job, result};
})();
if (typeof module !== 'undefined') module.exports = MOS_BRIDGE;

function mosBridgeContext_() {
  const policy = mosPolicy_(), p = policy.properties;
  if (!policy.ok || p.MOS_TEST_BRIDGE_MODE !== 'QUEUE') throw Error('BRIDGE_CONFIGURATION_REQUIRED');
  let approved;
  try { approved = JSON.parse(p.MOS_TEST_BRIDGE_APPROVAL || 'null'); } catch (_) {}
  if (!approved || approved.scriptId !== ScriptApp.getScriptId() ||
    approved.folderId !== p.MOS_TEST_BRIDGE_FOLDER_ID || approved.parentId !== p.MOS_SHARED_PROJECT_FOLDER_ID ||
    !/^[\w-]{10,}$/.test(approved.folderId) || !/^[\w-]{10,}$/.test(approved.parentId) ||
    MOS_RESOURCE_KEYS.some(k => p[k] === approved.folderId)) throw Error('BRIDGE_BINDING_MISMATCH');
  const folder = DriveApp.getFolderById(approved.folderId);
  const parents = folder.getParents(); let parentMatches = false;
  while (parents.hasNext()) if (parents.next().getId() === approved.parentId) parentMatches = true;
  if (folder.isTrashed() || folder.getName() !== 'MOS DEV Test Bridge' || !parentMatches) throw Error('BRIDGE_FOLDER_INVALID');
  return {folder, folderId: approved.folderId, scriptId: approved.scriptId};
}

function mosBridgeJson_(file, limit) {
  if (file.isTrashed() || file.getSize() > limit) throw Error('BRIDGE_FILE_INVALID');
  return JSON.parse(file.getBlob().getDataAsString());
}

function mosBridgeSnapshot_(ctx) {
  const files = ctx.folder.getFiles(), jobs = [], workers = [];
  let count = 0;
  while (files.hasNext()) {
    if (++count > 100) throw Error('BRIDGE_ARCHIVE_COMPLETED_RUNS');
    const file = files.next(), name = file.getName();
    try {
      if (/^worker-[a-f0-9-]+\.json$/i.test(name)) {
        const w = mosBridgeJson_(file, 12000);
        if (w.protocol === 1 && MOS_BRIDGE.uuid(w.workerId) && name === 'worker-' + w.workerId + '.json' &&
          w.scriptId === ctx.scriptId && ['READY', 'BUSY'].includes(w.state) &&
          Number.isFinite(Date.parse(w.updatedAt)) && Math.abs(Date.now() - Date.parse(w.updatedAt)) < 90000) workers.push(w);
      } else if (/^job-[a-f0-9-]+\.json$/i.test(name)) {
        const request = MOS_BRIDGE.job(mosBridgeJson_(file, 12000), ctx.scriptId, Date.now());
        if (name !== 'job-' + request.jobId + '.json') continue;
        const data = file.getDescription() ? JSON.parse(file.getDescription()) : {state: 'QUEUED'};
        if (!MOS_BRIDGE.states.includes(data.state)) continue;
        jobs.push({file, request, data});
      }
    } catch (_) { /* Malformed, expired or unrelated files never become executable work. */ }
  }
  jobs.sort((a, b) => Date.parse(a.request.createdAt) - Date.parse(b.request.createdAt));
  return {jobs, workers};
}

/** UI polling is the dispatcher. Only Apps Script assigns owners, under its script lock. */
function mosBridgeDispatch_(ctx, snapshot) {
  for (const worker of snapshot.workers.filter(w => w.state === 'READY')) {
    if (snapshot.jobs.some(j => ['DISPATCHED', 'RUNNING'].includes(j.data.state) && j.data.workerId === worker.workerId)) continue;
    const job = snapshot.jobs.find(j => j.data.state === 'QUEUED');
    if (!job) break;
    job.data = {state: 'DISPATCHED', workerId: worker.workerId, stage: 'WAITING_FOR_WORKER', updatedAt: new Date().toISOString()};
    job.file.setDescription(JSON.stringify(job.data));
  }
}

function mosQueueTest(workflow, mode, requestId) {
  if (!MOS_BRIDGE.workflows.includes(workflow) || !MOS_BRIDGE.modes.includes(mode) || !MOS_BRIDGE.uuid(requestId))
    return {ok: false, code: 'INVALID_TEST_SELECTION'};
  if (mosBridgeDocumentActive_()) return {ok: false, code: 'DOCUMENT_RUN_ACTIVE'};
  const lock = LockService.getScriptLock();
  let locked = false;
  try {
    lock.waitLock(10000); locked = true;
    if (mosBridgeDocumentActive_()) return {ok: false, code: 'DOCUMENT_RUN_ACTIVE'};
    const ctx = mosBridgeContext_(), snapshot = mosBridgeSnapshot_(ctx);
    const existing = snapshot.jobs.find(j => j.request.jobId === requestId);
    if (existing) {
      if (existing.request.workflow !== workflow || existing.request.mode !== mode) return {ok: false, code: 'REQUEST_CONFLICT'};
      return {ok: true, jobId: requestId, state: existing.data.state};
    }
    if (ctx.folder.getFilesByName('job-' + requestId + '.json').hasNext()) return {ok: false, code: 'REQUEST_EXPIRED_OR_INVALID'};
    if (snapshot.jobs.filter(j => ['QUEUED', 'DISPATCHED', 'RUNNING'].includes(j.data.state)).length >= 10)
      return {ok: false, code: 'QUEUE_CAPACITY_REACHED'};
    const now = Date.now(), request = {protocol: 1, kind: 'fixture-tests', scriptId: ctx.scriptId, jobId: requestId,
      workflow, mode, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 86400000).toISOString()};
    const file = ctx.folder.createFile('job-' + requestId + '.json', JSON.stringify(request), 'application/json');
    file.setDescription(JSON.stringify({state: 'QUEUED', updatedAt: request.createdAt, stage: 'WAITING_FOR_WORKER'}));
    snapshot.jobs.push({file, request, data: {state: 'QUEUED'}});
    mosBridgeDispatch_(ctx, snapshot);
    return {ok: true, jobId: requestId, state: 'QUEUED'};
  } catch (_) { return {ok: false, code: 'BRIDGE_UNAVAILABLE_CHECK_SETUP'}; }
  finally { if (locked) lock.releaseLock(); }
}

/** Read properties only: never compete for the document worker's script lock. */
function mosBridgeDocumentActive_() {
  try {
    if (PropertiesService.getScriptProperties().getProperty('MOS_DOCUMENT_SWITCH')) return true;
    const s = JSON.parse(PropertiesService.getScriptProperties().getProperty('MOS_DOCUMENT_RUN') || 'null');
    return !!s && s.state !== 'COMPLETE' && (s.state !== 'CANCELLED' || s.lease?.expiresAt > Date.now());
  } catch (_) { return true; } // Unreadable state must not start unrelated work.
}

function mosGetTestDashboard() {
  if (mosBridgeDocumentActive_()) return {ready: false, workerOnline: false, suspended: true,
    jobs: [], code: 'DOCUMENT_RUN_ACTIVE'};
  const lock = LockService.getScriptLock();
  let locked = false;
  try {
    lock.waitLock(10000); locked = true;
    if (mosBridgeDocumentActive_()) return {ready: false, workerOnline: false, suspended: true,
      jobs: [], code: 'DOCUMENT_RUN_ACTIVE'};
    const ctx = mosBridgeContext_(), snapshot = mosBridgeSnapshot_(ctx);
    mosBridgeDispatch_(ctx, snapshot);
    const jobs = snapshot.jobs.slice(-10).reverse().map(j => {
      const item = {jobId: j.request.jobId, workflow: j.request.workflow, mode: j.request.mode,
        state: j.data.state, createdAt: j.request.createdAt,
        stage: /^[A-Z0-9_.-]{1,80}$/i.test(j.data.stage || '') ? j.data.stage : j.data.state,
        stale: ['DISPATCHED', 'RUNNING'].includes(j.data.state) && Date.now() - Date.parse(j.data.updatedAt || '') > 120000};
      if (['PASSED', 'FAILED', 'PARTIAL', 'BLOCKED'].includes(j.data.state) && j.data.resultFileId) {
        try {
          const file = DriveApp.getFileById(j.data.resultFileId), parents = file.getParents(); let bound = false;
          while (parents.hasNext()) if (parents.next().getId() === ctx.folderId) bound = true;
          if (!bound || file.getName() !== 'result-' + j.request.jobId + '.json') throw Error('RESULT_BINDING_MISMATCH');
          const raw = mosBridgeJson_(file, 256000);
          if (raw.bridgeJobId !== j.request.jobId) throw Error('RESULT_JOB_MISMATCH');
          item.result = MOS_BRIDGE.result(raw, j.request);
          const expectedState = item.result.status === 'BLOCKED' && j.request.workflow === 'integrated' ? 'PARTIAL' : item.result.status;
          if (expectedState !== j.data.state) { delete item.result; throw Error('RESULT_STATE_MISMATCH'); }
        } catch (_) { item.resultError = 'RESULT_UNAVAILABLE'; }
      }
      return item;
    });
    return mosSanitize_({ready: true, workerOnline: snapshot.workers.length > 0, jobs, code: 'BRIDGE_READY'});
  } catch (_) { return {ready: false, workerOnline: false, jobs: [], code: 'BRIDGE_CONFIGURATION_OR_AUTHORIZATION_REQUIRED'}; }
  finally { if (locked) lock.releaseLock(); }
}
