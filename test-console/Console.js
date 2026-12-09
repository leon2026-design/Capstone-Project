/** Registry is metadata only. Never resolve an arbitrary global function by name. */
const MOS_WORKFLOWS = Object.freeze([
  {id: 'offline.demo', title: 'Offline result demonstration', mode: 'offline', enabled: true},
  {id: 'marketing.document', title: 'One real document: extraction, import and bounded research', mode: 'document', enabled: true},
  {id: 'test.market', title: 'Marketing fixture tests', mode: 'worker', enabled: true},
  {id: 'test.audio', title: 'Audio / Mediabase fixture tests', mode: 'worker', enabled: true},
  {id: 'test.integrated', title: 'Both independent test suites', mode: 'worker', enabled: true},
  {id: 'marketing.extraction', title: 'Marketing report extraction', mode: 'live', enabled: false},
  {id: 'marketing.djResearch', title: 'DJ identity research', mode: 'live', enabled: false},
  {id: 'mediabase.reporting', title: 'Mediabase reporting adapter', mode: 'future', enabled: false},
  {id: 'rights.registration', title: 'Rights-registration tests', mode: 'future', enabled: false}
]);

function mosListWorkflows() {
  return MOS_WORKFLOWS.map(w => ({id: w.id, title: w.title, mode: w.mode, enabled: w.enabled}));
}

function mosSanitize_(value, depth) {
  if ((depth || 0) > 8) return '[omitted]';
  if (typeof value === 'string') return mosRedact_(value);
  if (Array.isArray(value)) return value.map(item => mosSanitize_(item, (depth || 0) + 1));
  if (value && typeof value === 'object') {
    const safe = {};
    Object.keys(value).forEach(key => {
      safe[mosRedact_(key)] = /key|token|secret|password|credential/i.test(key)
        ? '[redacted]' : mosSanitize_(value[key], (depth || 0) + 1);
    });
    return safe;
  }
  return value;
}

// Versioned, browser-safe result contract; avoid arbitrary payloads and exception objects.
function mosResult_(workflowId, status, code, startedAt, checks, metrics) {
  return mosSanitize_({
    schemaVersion: '1', runId: Utilities.getUuid(), workflowId,
    mode: 'offline', status, startedAt, completedAt: new Date().toISOString(),
    summary: mosRedact_(code), checks: checks || [],
    metrics: metrics || {apiCalls: 0, resourceWrites: 0, estimatedUsd: 0},
    artifacts: [], errors: status === 'FAILED' ? [{code: 'WORKFLOW_FAILED', message: 'Offline workflow failed safely.'}] : []
  });
}

function mosOfflineDemo_() {
  const startedAt = new Date().toISOString();
  // Fictional in-memory data. No Properties writes, Drive, Sheets, fetch or live entry points.
  const events = [{id: 'event-a'}, {id: 'event-a'}, {id: 'event-b'}];
  const unique = new Set(events.map(event => event.id)).size;
  return mosResult_('offline.demo', unique === 2 ? 'PASSED' : 'FAILED',
    'OFFLINE_DEMONSTRATION_COMPLETE', startedAt,
    [{code: 'DUPLICATE_EVENT_DETECTED', passed: unique === 2}],
    {apiCalls: 0, resourceWrites: 0, estimatedUsd: 0, inputEvents: events.length, uniqueEvents: unique});
}

function mosRunWorkflow(workflowId) {
  const startedAt = new Date().toISOString();
  // All public input is untrusted; never echo unknown input into a result or log.
  if (typeof workflowId !== 'string' || !MOS_WORKFLOWS.some(w => w.id === workflowId))
    return mosResult_('unknown', 'BLOCKED', 'UNKNOWN_WORKFLOW', startedAt);
  if (workflowId !== 'offline.demo')
    return mosResult_(workflowId, 'BLOCKED', 'LIVE_OR_UNIMPLEMENTED_WORKFLOW_DISABLED', startedAt);
  try { return mosOfflineDemo_(); }
  catch (_) { return mosResult_('offline.demo', 'FAILED', 'OFFLINE_DEMONSTRATION_FAILED', startedAt); }
}

function mosGetSetupStatus() {
  return {consoleVersion: '1', configuration: mosValidateConfiguration(), workflows: mosListWorkflows()};
}

function mosRequireContactReviewIdle_() {
  const run = mosDocumentRead_();
  if (run?.state === 'RUNNING' || run?.lease?.expiresAt > Date.now()) throw Error('CONTACT_REVIEW_BATCH_ACTIVE');
}

function mosContactReviewer_(write) {
  const policy = mosPolicy_();
  if (!policy.ok) throw Error('CONTACT_REVIEW_UNAVAILABLE');
  const email = Session.getActiveUser().getEmail();
  if (!email) throw Error('CONTACT_REVIEW_IDENTITY_REQUIRED');
  mosRequireContactReviewIdle_();
  const file = DriveApp.getFileById(policy.properties.CONTACT_DATABASE_SPREADSHEET_ID);
  const permission = String(file.getAccess(email));
  const canEdit = ['OWNER', 'ORGANIZER', 'FILE_ORGANIZER', 'EDIT'].includes(permission);
  if (file.isTrashed() || (!canEdit && (write || !['VIEW', 'COMMENT'].includes(permission)))) {
    throw Error('CONTACT_REVIEW_ACCESS_REQUIRED');
  }
  return {ss: SpreadsheetApp.openById(file.getId()), email, canEdit};
}

function mosGetContactReviewQueue() {
  const {ss, canEdit} = mosContactReviewer_(false);
  const read = (name, headers) => djEnrichmentReadTable(ss, name, headers).rows;
  const pending = read(DJ_ENRICHMENT_CANDIDATE_SHEET, DJ_ENRICHMENT_CANDIDATE_HEADERS)
    .filter(row => ['PENDING_REVIEW', 'CONFLICTING'].includes(row[12]));
  if (!pending.length) return {canEdit, total: 0, cards: []};
  const jobs = new Map(read(DJ_ENRICHMENT_JOB_SHEET, DJ_ENRICHMENT_JOB_HEADERS).map(row => [row[0], row]));
  const groups = new Map();
  for (const row of pending) {
    const key = row[2] ? 'contact:' + row[2] : row[3] ? 'observation:' + row[3] : 'candidate:' + row[0];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const selected = [...groups.values()].slice(0, 15);
  const masterRows = ss.getSheetByName('Master_Contacts')?.getDataRange().getDisplayValues() || [];
  const idColumn = masterRows[0]?.indexOf('Contact ID') ?? -1;
  const nameColumn = masterRows[0]?.indexOf('Name / DJ Alias') ?? -1;
  const names = new Map();
  if (idColumn >= 0 && nameColumn >= 0) {
    for (const row of masterRows.slice(1)) if (row[idColumn]) names.set(row[idColumn], row[nameColumn]);
  }
  const evidenceById = new Map(selected.flatMap(rows => rows.slice(0, 12)).map(row => [row[0], []]));
  for (const [, id, type, value, url, , status] of read(DJ_ENRICHMENT_EVIDENCE_SHEET, DJ_ENRICHMENT_EVIDENCE_HEADERS)) {
    const evidence = evidenceById.get(id);
    if (evidence && evidence.length < 8) evidence.push({type, value: value.slice(0, 600), url, status});
  }
  const campaigns = new Map();
  const links = ss.getSheetByName('DJ_Engagement_Links')?.getDataRange().getDisplayValues() || [];
  const contactColumn = links[0]?.indexOf('Contact ID') ?? -1;
  const campaignColumn = links[0]?.indexOf('Campaign') ?? -1;
  if (contactColumn >= 0 && campaignColumn >= 0) {
    for (const row of links.slice(1)) if (row[campaignColumn]) campaigns.set(row[contactColumn], row[campaignColumn]);
  }
  const cards = selected.map(rows => {
    const candidates = rows.slice(0, 12).map(row => ({
      id: row[0], platform: row[4], url: row[5], value: row[6], source: row[7],
      status: row[12], evidence: evidenceById.get(row[0])
    }));
    const aliases = new Map();
    const addAlias = value => {
      if (typeof value !== 'string' || !value.trim()) return;
      const alias = value.trim();
      const key = alias.toLowerCase();
      if (!aliases.has(key)) aliases.set(key, alias);
    };
    addAlias(names.get(rows[0][2]));
    for (const jobId of new Set(rows.map(row => row[1]))) {
      try {
        const saved = JSON.parse(jobs.get(jobId)?.[11] || '{}');
        if (Array.isArray(saved?.aliases)) saved.aliases.forEach(addAlias);
      } catch (_) { /* Older rows may have no identity snapshot. */ }
    }
    if (!aliases.size) {
      for (const candidate of candidates) {
        if (candidate.status === 'CONFLICTING') continue;
        for (const item of candidate.evidence) {
          if (item.type === 'DJ_ALIAS_MATCH' && ['STRONG', 'SUPPORTING'].includes(item.status)) addAlias(item.value);
        }
      }
      if (aliases.size > 1) aliases.clear();
    }
    const [name = 'Contact awaiting identification', ...otherNames] = aliases.values();
    return {name, aliases: otherNames, campaign: campaigns.get(rows[0][2]) || '',
      remaining: Math.max(0, rows.length - candidates.length), candidates};
  });
  return {canEdit, total: groups.size, cards};
}

function mosReviewContactCandidate(id, decision, notes) {
  const {ss, email} = mosContactReviewer_(true);
  if (typeof id !== 'string' || typeof decision !== 'string' || typeof notes !== 'string' ||
      !notes.trim() || notes.length > 500) throw Error('REVIEW_NOTE_REQUIRED');
  return djEnrichmentReview(ss, id, decision, email, notes, mosRequireContactReviewIdle_);
}

// Only static template calls include HTML. Request parameters select a view, never a file.
function mosView_(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

function doGet(e) {
  const workflow = e?.parameter?.workflow;
  const page = HtmlService.createTemplateFromFile('Index');
  page.consoleUrl = ScriptApp.getService().getUrl() || '';
  page.initialView = ['reports', 'mlc', 'developer'].includes(workflow) ? workflow : 'overview';
  return page.evaluate()
    .setTitle(workflow === 'mlc' ? 'MLC Works — MOS DEV' : 'Music Operations Suite — DEV')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
