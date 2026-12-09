/** DEV-only real-document controller. No automatic approval or outreach.
 * Public functions return explicit safe fields. Actual work starts only via Start/Resume.
 * The browser advances manual tests. Daily pickup advances its reports server-side.
 */
const MOS_DOCUMENT_STATE = 'MOS_DOCUMENT_RUN';
const MOS_DOCUMENT_CANCELLED_FILE = 'MOS_CANCELLED_PDF_';
const MOS_DOCUMENT_USAGE = 'MOS_Document_Usage';
const MOS_DOCUMENT_USAGE_HEADERS = ['Request ID','Run ID','Phase','Model','Started At','Completed At',
  'Status','Input Tokens','Output Tokens','Reasoning Tokens','Web Searches','Input USD / 1M',
  'Output USD / 1M','Search USD / 1K'];
let MOS_DOCUMENT_EXECUTION = null;
let MOS_DOCUMENT_ACCOUNTING_FAILED = false;

function mosDocumentRead_() {
  mosDocumentRequire_(!PropertiesService.getScriptProperties().getProperty('MOS_DOCUMENT_SWITCH'), 'DOCUMENT_SETUP_INCOMPLETE');
  return JSON.parse(PropertiesService.getScriptProperties().getProperty(MOS_DOCUMENT_STATE) || 'null');
}
function mosDocumentSave_(s) {
  s.updatedAt = new Date().toISOString();
  PropertiesService.getScriptProperties().setProperty(MOS_DOCUMENT_STATE, JSON.stringify(s));
}
function mosDocumentTerminal_(s) {
  return s?.state === 'COMPLETE' || s?.state === 'CANCELLED';
}
function mosDocumentWasCancelled_(fileId) {
  return !!PropertiesService.getScriptProperties().getProperty(MOS_DOCUMENT_CANCELLED_FILE + fileId);
}
function mosDocumentAssertNotCancelled_() {
  if (MOS_DOCUMENT_EXECUTION) {
    const run = mosDocumentRead_();
    mosDocumentRequire_(run?.runId === MOS_DOCUMENT_EXECUTION.runId && run.state !== 'CANCELLED',
      'DOCUMENT_CANCELLED_BY_USER');
  }
}
function mosDocumentLock_(fn) {
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function mosDocumentRequire_(ok, code) { if (!ok) throw Error(code); }
function mosDocumentParents_(file, id) {
  const parents = file.getParents();
  while (parents.hasNext()) if (parents.next().getId() === id) return true;
  return false;
}
function mosDocumentContext_() {
  mosDocumentRequire_(!PropertiesService.getScriptProperties().getProperty('MOS_DOCUMENT_SWITCH'), 'DOCUMENT_SETUP_INCOMPLETE');
  const policy = mosPolicy_(), p = policy.properties;
  mosDocumentRequire_(policy.ok, 'DEV_BINDINGS_REQUIRED');
  let approval; try { approval = JSON.parse(p.MOS_DOCUMENT_TEST_APPROVAL || 'null'); } catch (_) {}
  mosDocumentRequire_(p.MOS_DOCUMENT_TEST_ENABLED === 'true' && approval &&
    approval.scriptId === ScriptApp.getScriptId() && approval.budgetMode === 'UNCAPPED_ONE_DOCUMENT' &&
    approval.parentId === p.MOS_SHARED_PROJECT_FOLDER_ID &&
    MOS_RESOURCE_KEYS.every(k => approval[k] === p[k]), 'DOCUMENT_APPROVAL_REQUIRED');
  mosDocumentRequire_(p.MARKETING_EXTRACTION_PROVIDER === 'openai' &&
    p.OPENAI_REASONING_EFFORT === 'low' && p.OPENAI_RESEARCH_REASONING_EFFORT === 'medium' &&
    p.MA06_MAX_CONTACTS_PER_RUN === '5', 'DOCUMENT_SETTINGS_MISMATCH');
  mosDocumentRequire_(!!String(p.OPENAI_API_KEY || '').trim(), 'OPENAI_API_KEY_REQUIRED');
  mosDocumentRequire_(typeof runMarketingAgent === 'function' && typeof runDJEnrichmentLive === 'function',
    'MARKETING_RUNTIME_REQUIRED');
  const input = DriveApp.getFolderById(p.PARSER_INPUT_FOLDER), output = DriveApp.getFolderById(p.PARSER_OUTPUT_FOLDER);
  [input, output].forEach(f => mosDocumentRequire_(!f.isTrashed() && f.getName().startsWith('MOS DEV ') &&
    mosDocumentParents_(f, approval.parentId), 'DEV_FOLDER_INVALID'));
  [p.SPREADSHEET_DATA_EXTRACTION, p.CONTACT_DATABASE_SPREADSHEET_ID].forEach(id => {
    const f = DriveApp.getFileById(id);
    mosDocumentRequire_(!f.isTrashed() && f.getName().startsWith('MOS DEV ') &&
      f.getMimeType() === 'application/vnd.google-apps.spreadsheet', 'DEV_SPREADSHEET_INVALID');
    // Sheets live inside the explicitly approved Contacts/Extraction folders, inside DEV parent.
    let within = mosDocumentParents_(f, approval.parentId);
    const parents = f.getParents();
    while (!within && parents.hasNext()) if (mosDocumentParents_(parents.next(), approval.parentId)) within = true;
    mosDocumentRequire_(within, 'DEV_SPREADSHEET_PARENT_INVALID');
  });
  return {p, input, output, db: SpreadsheetApp.openById(p.CONTACT_DATABASE_SPREADSHEET_ID),
    source: SpreadsheetApp.openById(p.SPREADSHEET_DATA_EXTRACTION)};
}
function mosDocumentInput_(ctx, selectedId, archived, scheduled) {
  if (scheduled) {
    const f = DriveApp.getFileById(selectedId);
    const imported = JSON.parse(PropertiesService.getScriptProperties().getProperty('MA_REPORT_' + selectedId) || 'null')?.state === 'IMPORTED';
    const inInput = mosDocumentParents_(f, ctx.p.PARSER_INPUT_FOLDER);
    const inOutput = mosDocumentParents_(f, ctx.p.PARSER_OUTPUT_FOLDER);
    mosDocumentRequire_(!f.isTrashed() && mosPickupSupportsFile_(f) &&
      (archived ? inOutput : (inInput || (imported && inOutput))), 'QUEUED_PDF_MOVED_OR_CHANGED');
    return f;
  }
  const files = ctx.input.getFiles(); let selected = null;
  while (files.hasNext()) {
    const f = files.next(); if (f.isTrashed()) continue;
    mosDocumentRequire_(f.getMimeType() === 'application/pdf' && (!selectedId || f.getId() === selectedId) && !selected,
      'INPUT_REQUIRES_ONLY_SELECTED_PDF');
    selected = f;
  }
  if (archived) {
    mosDocumentRequire_(!selected, 'INPUT_MUST_BE_EMPTY_AFTER_IMPORT');
    const f = DriveApp.getFileById(selectedId);
    mosDocumentRequire_(!f.isTrashed() && mosDocumentParents_(f, ctx.p.PARSER_OUTPUT_FOLDER), 'PDF_NOT_ARCHIVED');
    return f;
  }
  // Import can complete before a client receives the previous response.
  if (!selected && selectedId) {
    const checkpoint = JSON.parse(PropertiesService.getScriptProperties().getProperty('MA_REPORT_' + selectedId) || 'null');
    if (checkpoint?.state === 'IMPORTED') return mosDocumentInput_(ctx, selectedId, true);
  }
  mosDocumentRequire_(!!selected, 'ADD_ONE_PDF_TO_DEV_INPUT');
  return selected;
}
function mosDocumentEmpty_(ctx) {
  mosDocumentRequire_(ctx.db.getSheets().every(s => s.getLastRow() <= 1) &&
    ctx.source.getSheets().every(s => s.getLastRow() <= 1), 'FRESH_DEV_DATABASE_REQUIRED');
  mosDocumentRequire_(!Object.keys(ctx.p).some(k => /^MA_(JOB_|REPORT_|CONTENT_)/.test(k)), 'EXTRACTION_CHECKPOINTS_EXIST');
  mosDocumentRequire_(!ctx.p.MA06_CONTACT_IDS && !ctx.p.MA06_ENRICHMENT_LEASE && !ctx.p.MA_RUN_LEASE,
    'STALE_COHORT_OR_LEASE');
}
function mosDocumentIds_(db, reportUrl) {
  const master = db.getSheetByName('Master_Contacts');
  if (!master || master.getLastRow() < 2) return [];
  const rows = master.getDataRange().getDisplayValues(), column = rows[0].indexOf('Contact ID');
  mosDocumentRequire_(column >= 0, 'MASTER_HEADERS_INVALID');
  const ids = rows.slice(1).filter(r => r.some(v => String(v).trim())).map(r => r[column]);
  mosDocumentRequire_(ids.every(Boolean) && new Set(ids).size === ids.length, 'INVALID_IMPORTED_CONTACT_IDS');
  if (!reportUrl) return ids.sort();
  const sourceColumn = rows[0].indexOf('Sources');
  mosDocumentRequire_(sourceColumn >= 0, 'MASTER_HEADERS_INVALID');
  return rows.slice(1).filter(r => String(r[sourceColumn]).split(/\r?\n/).includes(reportUrl))
    .map(r => r[column]).sort();
}
function mosDocumentDigest_(ids) { return marketingDigest_(Utilities.newBlob(ids.join('\n')).getBytes()); }
function mosDocumentJobs_(ctx) {
  const s = ctx.db.getSheetByName('DJ_Enrichment_Jobs');
  if (!s || s.getLastRow() < 2) return [];
  return s.getDataRange().getDisplayValues().slice(1);
}
function mosDocumentFreeze_(ctx, s, ids) {
  const targets = djEnrichmentReadTargets(ctx.db).filter(t => t.contactId && djEnrichmentIdentity(t).usable);
  const eligible = new Set(targets.map(t => t.contactId));
  const rows = ids.map(id => [id, eligible.has(id) ? 'ELIGIBLE' : 'POLICY_OR_IDENTITY_EXCLUDED']);
  const name = s.sharedBooks ? 'MOS_Pickup_Cohorts' : 'MOS_Document_Cohort';
  const sheet = ctx.db.getSheetByName(name) || ctx.db.insertSheet(name);
  const headers = s.sharedBooks ? ['Run ID','Contact ID','Eligibility'] : ['Contact ID','Eligibility'];
  if (!sheet.getLastRow()) sheet.appendRow(headers);
  const existing = mosDocumentManifest_(ctx, s);
  if (existing.length) {
    mosDocumentRequire_(JSON.stringify(existing) === JSON.stringify(rows), 'COHORT_MANIFEST_ALREADY_EXISTS');
  } else if (rows.length) {
    const start = sheet.getLastRow() + 1;
    const values = s.sharedBooks ? rows.map(r => [s.runId, ...r]) : rows;
    ensureSheetRowCapacity(sheet, start + rows.length - 1);
    sheet.getRange(start, 1, values.length, headers.length).setValues(values);
  }
  s.eligibilityDigest = mosDocumentDigest_(rows.map(r => r.join('|')));
}
function mosDocumentManifest_(ctx, s) {
  const sheet = ctx.db.getSheetByName(s.sharedBooks ? 'MOS_Pickup_Cohorts' : 'MOS_Document_Cohort');
  if (!sheet || sheet.getLastRow() < 2) return [];
  const rows = sheet.getDataRange().getDisplayValues().slice(1);
  return s.sharedBooks ? rows.filter(r => r[0] === s.runId).map(r => r.slice(1)) : rows;
}
function mosDocumentEngineBusy_(s) {
  const key = s.phase === 'EXTRACTION' ? 'MA_RUN_LEASE' : 'MA06_ENRICHMENT_LEASE';
  return JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || 'null')?.expiresAt > Date.now();
}

// Only the scheduled parser's final durable save proves there is no later
// unaccounted request in this execution. Never infer this from a count alone.
function mosDocumentCheckpointSafe_(s, job) {
  return s.scheduled && s.phase === 'EXTRACTION' && !!s.lease?.id && job?.savedLease === s.lease.id &&
    job.fileId === s.documentId && job.digest === s.digest.slice(0, 16) &&
    job.sections.some(section => section.done) && !job.sections.some(section => section.failed);
}

function mosDocumentProgress_(ctx, s) {
  const checkpoint = JSON.parse(PropertiesService.getScriptProperties().getProperty('MA_REPORT_' + s.documentId) || 'null');
  let ids;
  if (s.sharedBooks) {
    const imported = checkpoint?.state === 'IMPORTED';
    if (imported) mosDocumentRequire_(Number.isInteger(checkpoint.sheetId), 'REPORT_TAB_ID_MISSING');
    const url = imported && ctx.source.getUrl().split('#')[0] + '#gid=' + checkpoint.sheetId;
    ids = imported && !checkpoint.duplicateOf && s.code !== 'DUPLICATE_REPORT_SKIPPED'
      ? mosDocumentIds_(ctx.db, url) : [];
  } else ids = mosDocumentIds_(ctx.db);
  const cohort = new Set(ids);
  const jobs = mosDocumentJobs_(ctx).filter(j => !s.sharedBooks || cohort.has(j[1]));
  const platforms = s.platforms || [];
  const manifest = mosDocumentManifest_(ctx, s);
  if (s.phase === 'RESEARCH' || s.phase === 'COMPLETE')
    mosDocumentRequire_(mosDocumentDigest_(manifest.map(r => r.join('|'))) === s.eligibilityDigest, 'COHORT_MANIFEST_CHANGED');
  const eligible = manifest.filter(r => r[1] === 'ELIGIBLE').map(r => r[0]);
  const finishedPlatforms = new Map();
  for (const job of jobs) {
    if (['QUEUED','PROCESSING'].includes(job[5])) continue;
    if (!finishedPlatforms.has(job[1])) finishedPlatforms.set(job[1], new Set());
    finishedPlatforms.get(job[1]).add(job[3]);
  }
  const completed = eligible.filter(id => platforms.every(platform => finishedPlatforms.get(id)?.has(platform)));
  const job = marketingLoadJob_(s.documentId);
  return {ids, jobs, eligible, completed, imported: checkpoint?.state === 'IMPORTED',
    savedAt: job?.savedAt, checkpointSafe: mosDocumentCheckpointSafe_(s, job),
    sectionsDone: job ? job.sections.filter(x => x.done).length : null,
    sectionsTotal: job ? job.sections.length : null,
    extractionBlocked: !!job && job.sections.some(x => x.failed)};
}
function mosDocumentUsage_(ctx, runId) {
  const sheet = ctx.db.getSheetByName(MOS_DOCUMENT_USAGE);
  const rows = sheet && sheet.getLastRow() > 1 ? sheet.getDataRange().getValues().slice(1).filter(r => r[1] === runId) : [];
  let cost = 0, known = true;
  // The existing price properties are shared, so don't total models with potentially different tariffs.
  if (new Set(rows.map(r => r[3])).size > 1) known = false;
  const totals = {requests: rows.length, inputTokens: 0, outputTokens: 0, reasoningTokens: 0, webSearchCalls: 0, unknownUsageRequests: 0};
  rows.forEach(r => {
    totals.inputTokens += Number(r[7]) || 0; totals.outputTokens += Number(r[8]) || 0;
    totals.reasoningTokens += Number(r[9]) || 0; totals.webSearchCalls += Number(r[10]) || 0;
    if (r[6] !== 'RECORDED') { totals.unknownUsageRequests++; known = false; }
    if (!(Number(r[11]) > 0 && Number(r[12]) > 0) || r[2] === 'research' && !(Number(r[13]) > 0)) known = false;
    cost += ((Number(r[7]) || 0) * (Number(r[11]) || 0) + (Number(r[8]) || 0) * (Number(r[12]) || 0)) / 1e6 +
      (Number(r[10]) || 0) * (Number(r[13]) || 0) / 1000;
  });
  return Object.assign(totals, {estimatedUsd: rows.length && known ? Math.round(cost * 1e6) / 1e6 : null,
    costStatus: known && rows.length ? 'ESTIMATE_NOT_INVOICE' : 'RATES_OR_USAGE_INCOMPLETE'});
}
function mosDocumentSnapshot_(ctx, s) {
  if (!s) return {ready: true, run: null, settings: {contactsPerBatch: 5, extractionEffort: 'low', researchEffort: 'medium',
    reviewEachBatch: ctx.p.MOS_DOCUMENT_REVIEW_EACH_BATCH === 'true', budget: 'No dollar cap — one document'}};
  const x = mosDocumentProgress_(ctx, s);
  const candidateSheet = ctx.db.getSheetByName('DJ_Enrichment_Candidates');
  let candidates = Math.max(0, (candidateSheet?.getLastRow() || 1) - 1);
  if (s.sharedBooks && candidates) {
    candidates = candidateSheet.getDataRange().getDisplayValues().slice(1)
      .filter(row => x.ids.includes(row[2]) && row[12] === 'PENDING_REVIEW').length;
  }
  const expired = s.state === 'RUNNING' && s.lease && s.lease.expiresAt <= Date.now();
  const engineBusy = expired && mosDocumentEngineBusy_(s);
  const overdue = s.state === 'RUNNING' && s.scheduled && !s.lease &&
    mosPickupOverdue_(PropertiesService.getScriptProperties());
  const health = expired ? (engineBusy || x.checkpointSafe ? 'RECOVERING' : 'INTERRUPTED') : overdue ? 'DELAYED' : '';
  const progressAt = x.savedAt && (!s.progressAt || x.savedAt > Date.parse(s.progressAt))
    ? new Date(x.savedAt).toISOString() : s.progressAt;
  return {schemaVersion: 'document-run/1', ready: true, run: {runId: s.runId, documentName: s.documentName, state: s.state, phase: s.phase,
    code: s.code || '', scheduled: !!s.scheduled, reviewEachBatch: !!s.reviewEachBatch, busy: !!s.lease && (s.lease.expiresAt > Date.now() || !!engineBusy),
    updatedAt: s.updatedAt, progressAt, health, refreshStep: s.refreshStep || '',
    contactsImported: x.ids.length, eligibleContacts: x.eligible.length, excludedContacts: x.ids.length - x.eligible.length,
    contactsResearched: x.completed.length, platformJobs: x.jobs.length, sectionsDone: x.sectionsDone, sectionsTotal: x.sectionsTotal,
    imported: x.imported, archived: x.imported && mosDocumentIsArchived_(ctx, s.documentId),
    candidates,
    usage: mosDocumentUsage_(ctx, s.runId), contactsUrl: ctx.db.getUrl(), extractionUrl: ctx.source.getUrl()}};
}

function mosDocumentIsArchived_(ctx, id) {
  try {
    const file = DriveApp.getFileById(id);
    return !file.isTrashed() && mosDocumentParents_(file, ctx.p.PARSER_OUTPUT_FOLDER);
  } catch (_) { return false; }
}
function mosGetDocumentStatus() {
  try { return mosDocumentSnapshot_(mosDocumentContext_(), mosDocumentRead_()); }
  catch (e) { return {ready: false, code: mosDocumentSafeCode_(e)}; }
}
function mosDocumentSafeCode_(error) {
  if (error?.code === 'SHEET_CAPACITY_FAILED') return error.code;
  const code = String(error?.message || '');
  if (/Lock timeout|timed out.*lock|lock.*timed out/i.test(code)) return 'LOCK_BUSY_RETRYABLE';
  if (/service invoked too many times in a short time|service (?:spreadsheets|drive) timed out|service unavailable/i.test(code)) {
    return 'TEMPORARY_GOOGLE_SERVICE_ERROR';
  }
  return /^[A-Z][A-Z0-9_]{3,85}$/.test(code) ? code : 'DOCUMENT_STEP_FAILED_CHECK_EXECUTION_LOG';
}
/** Start remains idempotent within the currently prepared document session. */
function mosStartDocumentTest() {
  return mosStartDocument_(null);
}
function mosStartDocument_(pickupId) {
  try {
    mosDocumentLock_(() => {
      const ctx = mosDocumentContext_();
      const previous = mosDocumentRead_();
      if (pickupId) {
        mosRequirePickupItem_(pickupId);
        if (previous?.documentId === pickupId) return;
        mosDocumentRequire_(!previous || (mosDocumentTerminal_(previous) && !(previous.lease?.expiresAt > Date.now())),
          'FINISH_CURRENT_DOCUMENT_FIRST');
      } else {
        if (previous) return;
        mosRequireManualSetup_();
        mosDocumentEmpty_(ctx);
      }
      const file = mosDocumentInput_(ctx, pickupId, false, !!pickupId);
      if (!pickupId) {
        const queued = PropertiesService.getScriptProperties().getProperty(MOS_PICKUP.item + file.getId());
        mosDocumentRequire_(!queued, 'REPORT_ALREADY_IN_DAILY_QUEUE');
      }
      mosDocumentRequire_(!mosDocumentWasCancelled_(file.getId()), 'DOCUMENT_CANCELLED_BY_USER');
      const checkpoint = pickupId && JSON.parse(ctx.p['MA_REPORT_' + pickupId] || 'null');
      const digest = marketingFullDigest_(file.getBlob().getBytes());
      if (checkpoint?.contentDigest) marketingCheckReportDigest_(digest, checkpoint.contentDigest);
      const master = ctx.db.getSheetByName('Master_Contacts') || ctx.db.insertSheet('Master_Contacts');
      if (!master.getLastRow()) master.getRange(1,1,1,MASTER_CONTACT_HEADERS.length).setValues([MASTER_CONTACT_HEADERS]);
      else indexRequiredHeaders(master.getDataRange().getDisplayValues()[0], MASTER_CONTACT_HEADERS, 'Master_Contacts');
      mosDocumentSave_({runId: Utilities.getUuid(), documentId: file.getId(), documentName: file.getName(),
        digest, state: 'RUNNING', phase: 'EXTRACTION',
        platforms: djEnrichmentLiveSettings_(PropertiesService.getScriptProperties()).platforms,
        cohortDigest: '', lease: null, stalled: 0, alreadyImported: checkpoint?.state === 'IMPORTED',
        scheduled: !!pickupId, sharedBooks: !!pickupId, reviewEachBatch: !pickupId && ctx.p.MOS_DOCUMENT_REVIEW_EACH_BATCH === 'true',
        createdAt: new Date().toISOString()});
    });
    return mosGetDocumentStatus();
  } catch (e) { return {ready: false, code: mosDocumentSafeCode_(e)}; }
}
function mosControlDocumentTest(action, expectedRunId, confirmInterrupted = false) {
  try {
    mosDocumentLock_(() => {
      mosDocumentContext_(); const s = mosDocumentRead_();
      mosDocumentRequire_(['pause','resume','cancel'].includes(action), 'INVALID_DOCUMENT_ACTION');
      if (!s && action === 'resume' && expectedRunId && mosPickupEntries_(PropertiesService.getScriptProperties().getProperties())
          .some(job => job.attention && job.checkpoint?.runId === expectedRunId)) throw Error('RETRY_HELD_REPORT');
      mosDocumentRequire_(!!s, 'DOCUMENT_RUN_MISMATCH');
      mosDocumentRequire_(action !== 'cancel' || !!expectedRunId, 'DOCUMENT_RUN_MISMATCH');
      mosDocumentRequire_(!expectedRunId || s.runId === expectedRunId, 'DOCUMENT_RUN_MISMATCH');
      if (mosDocumentTerminal_(s) && !(s.state === 'CANCELLED' && action === 'cancel')) return;
      if (action === 'cancel') {
        const p = PropertiesService.getScriptProperties();
        s.state = 'CANCELLED'; s.code = 'DOCUMENT_CANCELLED_BY_USER'; s.pauseAfterBatch = false;
        if (!(s.lease?.expiresAt > Date.now())) s.lease = null;
        s.updatedAt = new Date().toISOString();
        p.setProperties({[MOS_DOCUMENT_STATE]: JSON.stringify(s), [MOS_DOCUMENT_CANCELLED_FILE + s.documentId]: s.runId});
        if (p.getProperty(MOS_PICKUP.clock) && p.getProperty(MOS_PICKUP.active) && !mosPickupHasTicket_(p)) {
          mosPickupSchedule_(1);
        }
        return;
      }
      if (action === 'resume') {
        mosDocumentRequire_(!s.lease || (s.lease.expiresAt <= Date.now() && !mosDocumentEngineBusy_(s)), 'CURRENT_BATCH_STILL_RUNNING');
        const interrupted = (!!s.lease && !s.refreshStep) || s.code === 'INTERRUPTED_BATCH_REVIEW_USAGE_BEFORE_RESUME';
        if (interrupted) mosDocumentRequire_(confirmInterrupted === true && expectedRunId === s.runId,
          'INTERRUPTED_BATCH_REVIEW_USAGE_BEFORE_RESUME');
        if (s.scheduled) mosRequirePickupItem_(s.documentId);
        s.pauseAfterBatch = false;
        s.lease = null; s.state = 'RUNNING'; s.code = ''; s.stalled = 0;
        if (s.scheduled) {
          const store = PropertiesService.getScriptProperties();
          if (interrupted || !mosPickupHasTicket_(store)) mosPickupSchedule_(1);
        }
      } else if (s.lease?.expiresAt > Date.now()) {
        s.pauseAfterBatch = true;
        s.code = 'PAUSE_REQUESTED_WAITING_FOR_BATCH';
      } else { s.state = 'PAUSED'; s.code = 'PAUSED_BY_USER'; }
      mosDocumentSave_(s);
    });
    return mosGetDocumentStatus();
  } catch (e) { return {ready: false, code: mosDocumentSafeCode_(e)}; }
}
function mosAdvanceDocumentTest(runId) {
  return mosAdvanceDocument_(runId, null);
}
function mosAdvanceDocument_(runId, pickupId) {
  const started = Date.now();
  let owned = null;
  try {
    owned = mosDocumentLock_(() => {
      const ctx = mosDocumentContext_(), s = mosDocumentRead_();
      if (pickupId) {
        mosRequirePickupItem_(pickupId);
        mosDocumentRequire_(s?.scheduled && s.documentId === pickupId, 'DOCUMENT_RUN_MISMATCH');
      }
      mosDocumentRequire_(s && s.runId === runId, 'DOCUMENT_RUN_MISMATCH');
      mosDocumentRequire_(!s.scheduled || !!pickupId, 'USE_SCHEDULED_RESUME');
      if (s.state !== 'RUNNING') return null;
      if (s.lease) {
        if (s.lease.expiresAt > Date.now() || mosDocumentEngineBusy_(s)) return null;
        if (s.refreshStep) {
          s.lease = null; s.state = 'PAUSED'; s.code = 'REPORT_REFRESH_INTERRUPTED';
          mosDocumentSave_(s); return null;
        }
        if (s.pauseAfterBatch || !mosDocumentCheckpointSafe_(s, marketingLoadJob_(s.documentId))) {
          s.state = 'PAUSED';
          s.code = s.pauseAfterBatch ? 'PAUSED_BY_USER' : 'INTERRUPTED_BATCH_REVIEW_USAGE_BEFORE_RESUME';
          s.pauseAfterBatch = false;
          s.lease = null;
          mosDocumentSave_(s);
          return null;
        }
      }
      const file = mosDocumentInput_(ctx, s.documentId, s.phase === 'RESEARCH', s.scheduled);
      marketingCheckReportDigest_(marketingFullDigest_(file.getBlob().getBytes()), s.digest);
      const x = mosDocumentProgress_(ctx, s);
      if (s.phase === 'RESEARCH') {
        mosDocumentRequire_(x.imported && mosDocumentDigest_(x.ids) === s.cohortDigest, 'IMPORTED_COHORT_CHANGED');
        mosDocumentRequire_(x.jobs.every(j => x.ids.includes(j[1])), 'OUT_OF_COHORT_JOB');
        const pending = [...new Set(x.jobs.filter(j => ['QUEUED','PROCESSING'].includes(j[5]) && (!s.sharedBooks || x.eligible.includes(j[1]))).map(j => j[1]))];
        mosDocumentRequire_(s.sharedBooks || pending.length <= 5, 'OVERSIZED_PENDING_BATCH');
        const batch = pending.length ? pending.slice(0,5) : x.eligible.filter(id => !x.completed.includes(id)).slice(0,5);
        if (!batch.length) s.refreshStep = s.refreshStep || 'FOLLOW_UP';
        else {
          mosDocumentRequire_(!s.refreshStep, 'IMPORTED_COHORT_CHANGED');
          PropertiesService.getScriptProperties().setProperty('MA06_CONTACT_IDS', batch.join(','));
          s.batch = batch;
        }
      }
      s.lease = {id: Utilities.getUuid(), expiresAt: Date.now() + 32 * 60 * 1000};
      mosDocumentSave_(s); return s;
    });
    if (!owned) return mosGetDocumentStatus();
    MOS_DOCUMENT_EXECUTION = {startedAt: started, runId: owned.runId, leaseId: owned.lease.id, pickupId: owned.scheduled ? owned.documentId : null};
    const stage = owned.refreshStep || owned.phase;
    console.log('MOS batch started', owned.runId, owned.lease.id, stage);
    if (owned.phase === 'EXTRACTION') runMarketingAgent();
    else if (owned.refreshStep) {
      const ctx = mosDocumentContext_();
      if (owned.refreshStep === 'FOLLOW_UP') djFollowUpSync(ctx.db);
      else if (owned.refreshStep === 'ACTIONABLE') marketingRefreshActionable_(ctx.db, ctx.source);
      else throw Error('INVALID_REPORT_REFRESH_STEP');
    } else runDJEnrichmentLive(owned.sharedBooks ? {contactIds: owned.batch} : undefined);
    console.log('MOS batch checkpointing', owned.runId, owned.lease.id, stage);
    mosDocumentLock_(() => {
      const ctx = mosDocumentContext_(), s = mosDocumentRead_();
      mosDocumentRequire_(s?.lease?.id === owned.lease.id, 'DOCUMENT_LEASE_CHANGED');
      if (s.state === 'CANCELLED') { s.lease = null; mosDocumentSave_(s); return; }
      const x = mosDocumentProgress_(ctx, s);
      if (x.sectionsDone > (s.progressSections || 0) || x.completed.length > (s.progressContacts || 0)) {
        const saved = s.phase === 'EXTRACTION' && x.savedAt;
        s.progressAt = new Date(saved || Date.now()).toISOString();
        s.progressSections = x.sectionsDone;
        s.progressContacts = x.completed.length;
      }
      if (s.phase === 'EXTRACTION' && x.imported) {
        mosDocumentInput_(ctx, s.documentId, true, s.scheduled);
        const checkpoint = JSON.parse(ctx.p['MA_REPORT_' + s.documentId] || 'null');
        if (s.sharedBooks && (s.alreadyImported || checkpoint?.duplicateOf)) {
          s.state = 'COMPLETE'; s.phase = 'COMPLETE'; s.code = 'DUPLICATE_REPORT_SKIPPED';
          s.eligibilityDigest = mosDocumentDigest_([]);
        } else {
          mosDocumentRequire_(s.sharedBooks || x.ids.length > 0, 'NO_IMPORTED_CONTACTS');
          mosDocumentFreeze_(ctx, s, x.ids);
          s.cohortDigest = mosDocumentDigest_(x.ids); s.phase = 'RESEARCH'; s.stalled = 0;
        }
      } else if (s.phase === 'EXTRACTION' && x.extractionBlocked) {
        s.state = 'PAUSED'; s.code = 'EXTRACTION_SECTION_FAILED';
      } else if (owned.refreshStep === 'ACTIONABLE') {
        delete s.refreshStep; s.state = 'COMPLETE'; s.phase = 'COMPLETE'; s.code = 'RESEARCH_COMPLETE_HUMAN_REVIEW_REQUIRED';
      } else if (owned.refreshStep === 'FOLLOW_UP') {
        s.refreshStep = 'ACTIONABLE';
      } else if (s.phase === 'RESEARCH') {
        const signature = JSON.stringify(x.jobs.map(j => [j[0],j[5],j[6]]));
        s.stalled = s.lastSignature === marketingDigest_(Utilities.newBlob(signature).getBytes()) ? (s.stalled || 0) + 1 : 0;
        // Store a digest instead of platform job arrays in the bounded Script Property.
        s.lastSignature = marketingDigest_(Utilities.newBlob(signature).getBytes());
        if (s.stalled >= 3) { s.state = 'PAUSED'; s.code = 'NO_PROGRESS_REVIEW_REQUIRED'; }
        if (x.completed.length === x.eligible.length) { s.refreshStep = 'FOLLOW_UP'; s.stalled = 0; }
        else if (s.reviewEachBatch && x.completed.length > (owned.reviewedContacts || 0)) {
          s.state = 'PAUSED'; s.code = 'BATCH_COMPLETE_REVIEW_BEFORE_CONTINUING';
          s.reviewedContacts = x.completed.length;
        }
      }
      if (s.pauseAfterBatch && s.state === 'RUNNING') {
        s.state = 'PAUSED'; s.code = 'PAUSED_BY_USER';
      }
      s.pauseAfterBatch = false;
      s.lease = null; mosDocumentSave_(s);
    });
  } catch (e) {
    if (mosDocumentSafeCode_(e) !== 'DOCUMENT_CANCELLED_BY_USER') console.error(mosRedact_(String(e && e.stack || e)));
    if (owned) mosDocumentLock_(() => {
      const s = mosDocumentRead_();
      if (s?.lease?.id === owned.lease.id) {
        if (s.state !== 'CANCELLED') { s.state = 'PAUSED'; s.code = mosDocumentSafeCode_(e); }
        s.lease = null; mosDocumentSave_(s);
      }
    });
    else {
      const code = mosDocumentSafeCode_(e);
      if (pickupId && ['QUEUED_PDF_MOVED_OR_CHANGED', 'DOCUMENT_CONTENT_CHANGED', 'IMPORTED_COHORT_CHANGED',
        'COHORT_MANIFEST_CHANGED'].includes(code)) mosDocumentLock_(() => {
        const s = mosDocumentRead_();
        if (s?.runId === runId && s.state === 'RUNNING' && !s.lease) {
          s.state = 'PAUSED'; s.code = code; mosDocumentSave_(s);
        }
      });
      return {ready: false, code};
    }
  } finally {
    MOS_DOCUMENT_EXECUTION = null;
    if (owned && typeof mosStorageRecordBatch_ === 'function') mosStorageRecordBatch_(owned.phase, Date.now() - started);
  }
  return mosGetDocumentStatus();
}
/** Called immediately before each paid request. STARTED is persisted first. */
function mosDocumentBeforeRequest_(phase, model) {
  mosDocumentRequire_(!MOS_DOCUMENT_ACCOUNTING_FAILED, 'USAGE_RECORDING_FAILED');
  mosDocumentAssertNotCancelled_();
  const ctx = mosDocumentContext_(), s = mosDocumentRead_();
  mosDocumentRequire_(MOS_DOCUMENT_EXECUTION && s?.state === 'RUNNING' && s.runId === MOS_DOCUMENT_EXECUTION.runId &&
    s.lease?.id === MOS_DOCUMENT_EXECUTION.leaseId && s.lease.expiresAt > Date.now(), 'DOCUMENT_CONTROLLER_REQUIRED');
  mosDocumentRequire_(phase.toUpperCase() === s.phase, 'DOCUMENT_PHASE_MISMATCH');
  mosDocumentInput_(ctx, s.documentId, phase === 'research', s.scheduled);
  if (phase === 'research') {
    const ids = String(ctx.p.MA06_CONTACT_IDS || '').split(',').filter(Boolean);
    mosDocumentRequire_(ids.length > 0 && ids.length <= 5 && JSON.stringify(ids) === JSON.stringify(s.batch), 'RESEARCH_BATCH_CHANGED');
    const progress = mosDocumentProgress_(ctx, s);
    const all = progress.ids;
    mosDocumentRequire_(mosDocumentDigest_(all) === s.cohortDigest, 'IMPORTED_COHORT_CHANGED');
    mosDocumentRequire_(progress.jobs.every(j => all.includes(j[1]) &&
      (!['QUEUED','PROCESSING'].includes(j[5]) || s.sharedBooks || ids.includes(j[1]))), 'OUT_OF_COHORT_JOB');
  }
  return mosDocumentLock_(() => {
    mosDocumentAssertNotCancelled_();
    const current = mosDocumentRead_();
    mosDocumentRequire_(current?.state === 'RUNNING' && current.lease?.id === s.lease.id &&
      current.lease.expiresAt > Date.now(), 'DOCUMENT_CONTROLLER_REQUIRED');
    const sheet = ctx.db.getSheetByName(MOS_DOCUMENT_USAGE) || ctx.db.insertSheet(MOS_DOCUMENT_USAGE);
    if (!sheet.getLastRow()) sheet.appendRow(MOS_DOCUMENT_USAGE_HEADERS);
    const requestId = Utilities.getUuid();
    sheet.appendRow([requestId, s.runId, phase, model, new Date().toISOString(), '', 'STARTED', '', '', '', '',
      ctx.p.OPENAI_INPUT_USD_PER_1M_TOKENS || '', ctx.p.OPENAI_OUTPUT_USD_PER_1M_TOKENS || '', ctx.p.OPENAI_WEB_SEARCH_USD_PER_1K_CALLS || '']);
    SpreadsheetApp.flush();
    return {requestId, row: sheet.getLastRow(), databaseId: ctx.p.CONTACT_DATABASE_SPREADSHEET_ID};
  });
}
function mosDocumentRecordRequest_(request, usage, searches) {
  try {
  const sheet = SpreadsheetApp.openById(request.databaseId).getSheetByName(MOS_DOCUMENT_USAGE);
  mosDocumentRequire_(sheet.getRange(request.row,1).getValue() === request.requestId, 'USAGE_RECEIPT_CHANGED');
  sheet.getRange(request.row,6,1,6).setValues([[new Date().toISOString(), usage ? 'RECORDED' : 'USAGE_UNKNOWN',
    usage?.input_tokens || 0, usage?.output_tokens || 0, usage?.output_tokens_details?.reasoning_tokens || 0, searches || 0]]);
  SpreadsheetApp.flush();
  } catch (_) { MOS_DOCUMENT_ACCOUNTING_FAILED = true; throw Error('USAGE_RECORDING_FAILED'); }
}

// Only completed sessions can be replaced. Archived checkpoints stay in the approved
// Processed folder; old spreadsheets and PDFs are never reset or deleted.
function mosDocumentSheetId_(value) {
  const text = String(value || '').trim();
  const match = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]+)(?:[/?#].*)?$/.exec(text);
  const id = match ? match[1] : text;
  mosDocumentRequire_(/^[\w-]{10,}$/.test(id), 'INVALID_SPREADSHEET_LINK');
  return id;
}
function mosDocumentSessionKey_(key) {
  return /^MA_(JOB_|REPORT_|CONTENT_)/.test(key) ||
    ['MOS_DOCUMENT_RUN', 'MA06_CONTACT_IDS', 'CONTACT_REPORT_TAB_IDS'].includes(key);
}
function mosDocumentCheckNewSheet_(id, oldId) {
  const old = DriveApp.getFileById(oldId), file = DriveApp.getFileById(id);
  const parents = old.getParents();
  let sameFolder = false;
  while (parents.hasNext()) {
    const parent = parents.next();
    if (mosDocumentParents_(file, parent.getId())) sameFolder = true;
  }
  mosDocumentRequire_(sameFolder && !file.isTrashed() && file.getName().startsWith('MOS DEV ') &&
    file.getMimeType() === 'application/vnd.google-apps.spreadsheet', 'NEW_SHEET_MUST_BE_IN_SAME_DEV_FOLDER');
  mosDocumentRequire_(SpreadsheetApp.openById(id).getSheets().every(s => s.getLastRow() === 0), 'NEW_SPREADSHEET_MUST_BE_EMPTY');
}
/** Keep the previous sheet-switch implementation available to recover its saved journal. */
function mosPrepareDocument_(extraction, contacts, requestId, consent, pickupId) {
  try {
    mosDocumentRequire_(consent === 'PREPARE_NEW_RUN' &&
      /^[a-f0-9-]{36}$/i.test(String(requestId)), 'NEW_DOCUMENT_CONFIRMATION_REQUIRED');
    const sourceId = mosDocumentSheetId_(extraction), dbId = mosDocumentSheetId_(contacts);
    return mosDocumentLock_(() => {
      const store = PropertiesService.getScriptProperties();
      if (pickupId) mosRequirePickupItem_(pickupId);
      else mosRequireManualSetup_();
      let pending = JSON.parse(store.getProperty('MOS_DOCUMENT_SWITCH') || 'null');
      const last = JSON.parse(store.getProperty('MOS_DOCUMENT_LAST_SWITCH') || 'null');
      if (!pending && last?.requestId === requestId) {
        mosDocumentRequire_(last.extraction === sourceId && last.contacts === dbId, 'SETUP_REQUEST_CHANGED');
        return {ok: true, code: 'NEXT_DOCUMENT_READY', alreadyPrepared: true};
      }
      if (!pending) {
        const ctx = mosDocumentContext_(), run = mosDocumentRead_();
        mosDocumentRequire_(mosDocumentTerminal_(run) && !run.lease, 'FINISH_CURRENT_DOCUMENT_FIRST');
        mosDocumentRequire_(!ctx.p.MA_RUN_LEASE && !ctx.p.MA06_ENRICHMENT_LEASE, 'OTHER_EXECUTION_LEASE_PRESENT');
        const oldIds = MOS_RESOURCE_KEYS.map(k => ctx.p[k]);
        mosDocumentRequire_(sourceId !== dbId && !oldIds.includes(sourceId) && !oldIds.includes(dbId), 'NEW_DISTINCT_SPREADSHEETS_REQUIRED');
        mosDocumentCheckNewSheet_(sourceId, ctx.p.SPREADSHEET_DATA_EXTRACTION);
        mosDocumentCheckNewSheet_(dbId, ctx.p.CONTACT_DATABASE_SPREADSHEET_ID);
        const base = JSON.parse(ctx.p.MOS_APPROVED_DEV_RESOURCES);
        const approval = JSON.parse(ctx.p.MOS_DOCUMENT_TEST_APPROVAL);
        base.SPREADSHEET_DATA_EXTRACTION = approval.SPREADSHEET_DATA_EXTRACTION = sourceId;
        base.CONTACT_DATABASE_SPREADSHEET_ID = approval.CONTACT_DATABASE_SPREADSHEET_ID = dbId;
        const checkpoints = {};
        Object.keys(ctx.p).filter(mosDocumentSessionKey_).forEach(k => { checkpoints[k] = ctx.p[k]; });
        const archive = {schemaVersion: 1, previousRunId: run.runId, archivedAt: new Date().toISOString(),
          oldExtraction: ctx.p.SPREADSHEET_DATA_EXTRACTION, oldContacts: ctx.p.CONTACT_DATABASE_SPREADSHEET_ID,
          checkpoints, next: {extraction: sourceId, contacts: dbId, requestId},
          settings: {SPREADSHEET_DATA_EXTRACTION: sourceId, CONTACT_DATABASE_SPREADSHEET_ID: dbId,
            MOS_APPROVED_DEV_RESOURCES: JSON.stringify(base), MOS_DOCUMENT_TEST_APPROVAL: JSON.stringify(approval),
            MOS_DOCUMENT_REVIEW_EACH_BATCH: 'true', CONTACT_REPORT_TAB_IDS: ''}};
        const body = JSON.stringify(archive);
        const file = ctx.output.createFile('MOS-document-session-' + requestId + '.json', body, 'application/json');
        mosDocumentRequire_(file.getBlob().getDataAsString() === body, 'SESSION_ARCHIVE_VERIFICATION_FAILED');
        pending = {requestId, extraction: sourceId, contacts: dbId, archiveId: file.getId(),
          digest: marketingDigest_(Utilities.newBlob(body).getBytes())};
        // Guard is written before any active state is removed or rebound.
        store.setProperty('MOS_DOCUMENT_SWITCH', JSON.stringify(pending));
      }
      mosDocumentRequire_(pending.requestId === requestId && pending.extraction === sourceId && pending.contacts === dbId,
        'FINISH_PENDING_DOCUMENT_SETUP_FIRST');
      const file = DriveApp.getFileById(pending.archiveId), body = file.getBlob().getDataAsString();
      mosDocumentRequire_(marketingDigest_(Utilities.newBlob(body).getBytes()) === pending.digest, 'SESSION_ARCHIVE_CHANGED');
      const archive = JSON.parse(body);
      // Recheck emptiness on recovery; never clear data in either new workbook.
      mosDocumentCheckNewSheet_(sourceId, archive.oldExtraction);
      mosDocumentCheckNewSheet_(dbId, archive.oldContacts);
      Object.keys(archive.checkpoints).forEach(k => { if (mosDocumentSessionKey_(k)) store.deleteProperty(k); });
      store.setProperties(archive.settings, false);
      store.setProperty('MOS_DOCUMENT_LAST_SWITCH', JSON.stringify({requestId, extraction: sourceId, contacts: dbId}));
      store.deleteProperty('MOS_DOCUMENT_SWITCH');
      return {ok: true, code: 'NEXT_DOCUMENT_READY'};
    });
  } catch (e) { return {ok: false, code: mosDocumentSafeCode_(e)}; }
}
