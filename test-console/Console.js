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
