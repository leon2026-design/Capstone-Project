/** Standalone DEV console. No production IDs, credentials or live dispatch. */
const MOS_CONFIG_VERSION = '1';
const MOS_RESOURCE_KEYS = [
  'PARSER_INPUT_FOLDER', 'PARSER_OUTPUT_FOLDER',
  'SPREADSHEET_DATA_EXTRACTION', 'CONTACT_DATABASE_SPREADSHEET_ID'
];
const MOS_DEFAULTS = Object.freeze({
  MOS_ENVIRONMENT: 'DEV', MOS_CONFIG_VERSION: '1',
  MOS_TEST_BRIDGE_MODE: 'DISABLED',
  MOS_LIVE_OPERATIONS_ENABLED: 'false', MOS_PRODUCTION_WRITES_ENABLED: 'false',
  MOS_PAID_EXPERIMENTS_ENABLED: 'false', MOS_MEDIABASE_SUBMISSION_ENABLED: 'false',
  MARKETING_EXTRACTION_PROVIDER: 'openai', OPENAI_EXTRACTION_MODEL: 'gpt-6-luna',
  OPENAI_REASONING_EFFORT: 'low', OPENAI_RESEARCH_MODEL: 'gpt-6-luna',
  OPENAI_RESEARCH_REASONING_EFFORT: 'medium', MA06_MAX_CONTACTS_PER_RUN: '3',
  MA06_TIME_BUDGET_SECONDS: '210', MA06_MAX_PAGE_FETCHES: '4',
  OPENAI_RESEARCH_TIMEOUT_SECONDS: '90'
});

// Extends MarketingAgent.js marketingRedact_ semantics without loading the live agent.
// Configured values are removed first; opaque provider tokens need not resemble sk- keys.
function mosRedact_(value) {
  let text = String(value == null ? '' : value);
  const properties = PropertiesService.getScriptProperties().getProperties();
  Object.keys(properties).filter(key => /key|token|secret|password|credential/i.test(key))
    .map(key => properties[key]).filter(Boolean).sort((a, b) => b.length - a.length)
    .forEach(secret => { text = text.split(secret).join('[redacted]'); });
  if (typeof marketingRedact_ === 'function') text = marketingRedact_(text);
  return text.replace(/([?&](?:key|api_key|access_token)=)[^&\s"']+/gi, '$1[redacted]')
    .replace(/\bBearer\s+[^\s"',]+/gi, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9_*-]{8,}/g, 'sk-[redacted]');
}

function mosAnchor_(properties) {
  return !!properties.MOS_DEV_SCRIPT_ID &&
    properties.MOS_DEV_SCRIPT_ID === ScriptApp.getScriptId() &&
    (!properties.MOS_ENVIRONMENT || properties.MOS_ENVIRONMENT === 'DEV');
}

/** Editor-only initializer. Existing values, including unsafe values, are never overwritten. */
function mosInitializeDev() {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const store = PropertiesService.getScriptProperties(), properties = store.getProperties();
    if (!mosAnchor_(properties)) return {ok: false, code: 'DEV_SCRIPT_BINDING_REQUIRED'};
    const missing = {};
    Object.keys(MOS_DEFAULTS).forEach(key => {
      if (!Object.prototype.hasOwnProperty.call(properties, key)) missing[key] = MOS_DEFAULTS[key];
    });
    store.setProperties(missing, false);
    return {ok: true, code: 'DEFAULTS_INITIALIZED', addedKeys: Object.keys(missing)};
  } finally { lock.releaseLock(); }
}

/** Pure policy phase: never opens a Google resource until the complete binding passes. */
function mosPolicy_() {
  return mosPolicyForProperties_(PropertiesService.getScriptProperties().getProperties());
}
function mosPolicyForProperties_(p) {
  const checks = [];
  const add = (code, ok) => checks.push({code, ok: !!ok});
  add('DEV_SCRIPT_BINDING', mosAnchor_(p) && p.MOS_ENVIRONMENT === 'DEV');
  add('CONFIG_VERSION', p.MOS_CONFIG_VERSION === MOS_CONFIG_VERSION);
  add('MARKETING_PROVIDER', ['openai', 'gemini'].includes(p.MARKETING_EXTRACTION_PROVIDER));
  add('MODEL_SETTINGS', ['OPENAI_EXTRACTION_MODEL', 'OPENAI_RESEARCH_MODEL'].every(k =>
    typeof p[k] === 'string' && p[k].trim().length > 0));
  [['MA06_MAX_CONTACTS_PER_RUN', 1, 10], ['MA06_TIME_BUDGET_SECONDS', 30, 300],
    ['MA06_MAX_PAGE_FETCHES', 0, 6], ['OPENAI_RESEARCH_TIMEOUT_SECONDS', 10, 300]].forEach(([key, min, max]) => {
    const value = Number(p[key]);
    add(key + '_BOUNDED', p[key] !== undefined && p[key] !== '' && Number.isInteger(value) && value >= min && value <= max);
  });
  Object.keys(MOS_DEFAULTS).filter(k => /_ENABLED$/.test(k)).forEach(k => add(k, p[k] === 'false'));
  let approved;
  try { approved = JSON.parse(p.MOS_APPROVED_DEV_RESOURCES || 'null'); } catch (_) { approved = null; }
  add('APPROVED_DEV_RESOURCE_BINDINGS', approved && approved.scriptId === p.MOS_DEV_SCRIPT_ID &&
    MOS_RESOURCE_KEYS.every(k => typeof p[k] === 'string' && /^[A-Za-z0-9_-]{10,}$/.test(p[k]) &&
      approved[k] === p[k]));
  add('DISTINCT_DEV_RESOURCES', MOS_RESOURCE_KEYS.every(k => p[k]) &&
    new Set(MOS_RESOURCE_KEYS.map(k => p[k])).size === MOS_RESOURCE_KEYS.length);
  return {ok: checks.every(c => c.ok), checks, properties: p};
}

/** Read-only resource validation; returns codes, never IDs, names, keys or raw exceptions. */
function mosValidateConfiguration() {
  const result = mosValidateConfiguration_();
  console.log(JSON.stringify(result));
  return result;
}

function mosValidateConfiguration_() {
  try {
    const policy = mosPolicy_();
    if (!policy.ok) return {ready: false, offlineReady: true, liveEnabled: false, checks: policy.checks};
    const checks = policy.checks.slice(), p = policy.properties;
    MOS_RESOURCE_KEYS.forEach(key => {
      let ok = false;
      try {
        const folder = key === 'PARSER_INPUT_FOLDER' || key === 'PARSER_OUTPUT_FOLDER';
        const file = folder ? DriveApp.getFolderById(p[key]) : DriveApp.getFileById(p[key]);
        ok = !file.isTrashed() && file.getName().startsWith('MOS DEV ') &&
          (folder || file.getMimeType() === 'application/vnd.google-apps.spreadsheet');
        if (ok && !folder) ok = !!SpreadsheetApp.openById(p[key]).getSheets().length;
      } catch (_) { /* Avoid forwarding provider errors or resource details to the browser. */ }
      checks.push({code: key + '_ISOLATED_READABLE', ok});
    });
    return {ready: checks.every(c => c.ok), offlineReady: true, liveEnabled: false, checks};
  } catch (_) {
    return {ready: false, offlineReady: true, liveEnabled: false,
      checks: [{code: 'CONFIGURATION_READ_FAILED', ok: false}]};
  }
}

/** Run once in the Apps Script editor for a new Marketing console deployment. */
function mosConfigureMarketingFromProperties_() {
  return mosDocumentLock_(() => {
    const store = PropertiesService.getScriptProperties();
    const p = store.getProperties();
    const parentId = p.MOS_SHARED_PROJECT_FOLDER_ID;
    const scriptId = ScriptApp.getScriptId();
    for (const key of [...MOS_RESOURCE_KEYS, 'MOS_SHARED_PROJECT_FOLDER_ID', 'OPENAI_API_KEY']) {
      if (!String(p[key] || '').trim()) throw Error('Missing Script Property: ' + key);
    }
    mosDocumentRequire_(!MOS_RESOURCE_KEYS.some(k => p[k] === parentId), 'DISTINCT_DEV_RESOURCES_REQUIRED');
    mosDocumentRequire_(!p.MOS_DEV_SCRIPT_ID || p.MOS_DEV_SCRIPT_ID === scriptId, 'DEV_SCRIPT_BINDING_MISMATCH');
    mosDocumentRequire_(!p.MOS_DOCUMENT_SWITCH, 'DOCUMENT_SETUP_INCOMPLETE');

    const resources = {scriptId};
    MOS_RESOURCE_KEYS.forEach(key => { resources[key] = p[key]; });
    const document = {...resources, parentId, budgetMode: 'UNCAPPED_ONE_DOCUMENT'};
    const updates = {};
    for (const [key, expected] of Object.entries({
      MOS_APPROVED_DEV_RESOURCES: resources, MOS_DOCUMENT_TEST_APPROVAL: document
    })) {
      if (p[key]) {
        const existing = JSON.parse(p[key]);
        mosDocumentRequire_(Object.keys(expected).every(k => existing && existing[k] === expected[k]),
          'EXISTING_APPROVAL_CONFLICT');
      } else updates[key] = JSON.stringify(expected);
    }
    const defaults = {...MOS_DEFAULTS, MA06_MAX_CONTACTS_PER_RUN: '5'};
    for (const [key, value] of Object.entries(defaults)) {
      if (p[key] === undefined) updates[key] = value;
    }
    if (!p.MOS_DOCUMENT_TEST_APPROVAL && p.MA06_MAX_CONTACTS_PER_RUN === MOS_DEFAULTS.MA06_MAX_CONTACTS_PER_RUN)
      updates.MA06_MAX_CONTACTS_PER_RUN = '5';
    updates.MOS_DEV_SCRIPT_ID = scriptId;
    updates.MOS_DOCUMENT_TEST_ENABLED = 'true';
    const next = {...p, ...updates};
    const policy = mosPolicyForProperties_(next);
    const failed = policy.checks.filter(check => !check.ok).map(check => check.code);
    if (failed.length) throw Error('Check Script Properties: ' + failed.join(', '));
    mosDocumentRequire_(next.MARKETING_EXTRACTION_PROVIDER === 'openai' &&
      next.OPENAI_REASONING_EFFORT === 'low' && next.OPENAI_RESEARCH_REASONING_EFFORT === 'medium' &&
      next.MA06_MAX_CONTACTS_PER_RUN === '5', 'DOCUMENT_SETTINGS_MISMATCH');

    // Validate the folder layout before recording either approval.
    mosDocumentRequire_(!DriveApp.getFolderById(parentId).isTrashed(), 'DEV_FOLDER_INVALID');
    for (const key of MOS_RESOURCE_KEYS) {
      const folder = key === 'PARSER_INPUT_FOLDER' || key === 'PARSER_OUTPUT_FOLDER';
      const file = folder ? DriveApp.getFolderById(p[key]) : DriveApp.getFileById(p[key]);
      mosDocumentRequire_(!file.isTrashed() && file.getName().startsWith('MOS DEV '), 'DEV_RESOURCE_INVALID');
      let within = mosDocumentParents_(file, parentId);
      if (!folder) {
        mosDocumentRequire_(file.getMimeType() === 'application/vnd.google-apps.spreadsheet', 'DEV_SPREADSHEET_INVALID');
        SpreadsheetApp.openById(p[key]).getSheets();
        const parents = file.getParents();
        while (!within && parents.hasNext()) within = mosDocumentParents_(parents.next(), parentId);
      }
      mosDocumentRequire_(within, 'DEV_RESOURCE_PARENT_INVALID');
    }
    store.setProperties(updates, false);
    console.log('Marketing setup complete. Daily pickup can be enabled from the console.');
    return {ok: true, paidExecutionStarted: false};
  });
}
