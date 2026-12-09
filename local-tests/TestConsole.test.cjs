const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {setup} = require('./support/marketingFixture.cjs');

function fixture() {
  // Reuse the project's lock/clock/Utilities/VM fixture; stub all resource access.
  const t = setup(['MarketingAgent.js', 'test-console/Config.js', 'test-console/DocumentRun.js', 'test-console/Console.js']);
  for (const key of Object.keys(t.properties)) delete t.properties[key];
  t.context.PropertiesService.getScriptProperties = () => ({
    getProperty: key => t.properties[key] ?? null,
    getProperties: () => ({...t.properties}),
    setProperties: (values, remove) => {
      assert.equal(remove, false);
      Object.assign(t.properties, values);
    }
  });
  t.context.ScriptApp = {getScriptId: () => 'DEV_SCRIPT_ID'};
  const reads = [];
  t.context.DriveApp = {getFileById: id => {
    reads.push(id);
    const folder = id.includes('FOLDER');
    return {isTrashed: () => false, getName: () => 'MOS DEV synthetic ' + id,
      getMimeType: () => folder ? 'application/vnd.google-apps.folder' : 'application/vnd.google-apps.spreadsheet'};
  }};
  t.context.DriveApp.getFolderById = id => t.context.DriveApp.getFileById(id);
  t.context.SpreadsheetApp.openById = id => { reads.push(id); return {getSheets: () => [{}]}; };
  t.context.UrlFetchApp = {fetch: () => { throw Error('UNEXPECTED_PAID_CALL'); }};
  return {...t, reads, c: t.context};
}
function configure(t) {
  t.properties.MOS_DEV_SCRIPT_ID = 'DEV_SCRIPT_ID';
  assert.equal(t.c.mosInitializeDev().ok, true);
  const bindings = {scriptId: 'DEV_SCRIPT_ID', PARSER_INPUT_FOLDER: 'DEV_INPUT_FOLDER',
    PARSER_OUTPUT_FOLDER: 'DEV_OUTPUT_FOLDER', SPREADSHEET_DATA_EXTRACTION: 'DEV_EXTRACTION_BOOK',
    CONTACT_DATABASE_SPREADSHEET_ID: 'DEV_CONTACT_DATABASE'};
  Object.assign(t.properties, bindings);
  t.properties.MOS_APPROVED_DEV_RESOURCES = JSON.stringify(bindings);
}
test('contact review rejects anonymous callers and denies decisions to viewers', () => {
  const t = fixture();
  configure(t);
  let email = '';
  let permission = 'NONE';
  t.c.Session = {getActiveUser: () => ({getEmail: () => email})};
  t.c.DriveApp.getFileById = id => ({isTrashed: () => false, getId: () => id,
    getAccess: () => permission});
  assert.throws(() => t.c.mosGetContactReviewQueue(), /CONTACT_REVIEW_IDENTITY_REQUIRED/);
  email = 'reviewer@example.test';
  assert.throws(() => t.c.mosGetContactReviewQueue(), /CONTACT_REVIEW_ACCESS_REQUIRED/);
  permission = 'VIEW';
  assert.equal(t.c.mosContactReviewer_(false).canEdit, false);
  assert.throws(() => t.c.mosReviewContactCandidate('candidate', 'APPROVE', 'Note'), /CONTACT_REVIEW_ACCESS_REQUIRED/);
  permission = 'EDIT';
  t.c.djEnrichmentReview = (_ss, id, decision, reviewer, note) => ({id, decision, reviewer, note});
  assert.equal(t.c.mosReviewContactCandidate('candidate', 'APPROVE', 'Verified').reviewer, email);
});
test('contact cards use master names and recorded aliases rather than the platform in the job', () => {
  const t = fixture();
  configure(t);
  t.c.Session = {getActiveUser: () => ({getEmail: () => 'reviewer@example.test'})};
  t.c.DriveApp.getFileById = id => ({isTrashed: () => false, getId: () => id, getAccess: () => 'VIEW'});
  t.c.SpreadsheetApp.openById = () => ({getSheetByName: name => name === 'Master_Contacts' ? {
    getDataRange: () => ({getDisplayValues: () => [['Contact ID', 'Name / DJ Alias'], ['contact-1', 'Example Name']]})
  } : null});
  for (const kind of ['JOB', 'CANDIDATE', 'EVIDENCE']) {
    t.c['DJ_ENRICHMENT_' + kind + '_SHEET'] = kind;
    t.c['DJ_ENRICHMENT_' + kind + '_HEADERS'] = [];
  }
  const candidate = (id, job, contact, observation, platform) =>
    [id, job, contact, observation, platform, '', '', '', '', '', '', '', 'PENDING_REVIEW'];
  t.c.djEnrichmentReadTable = (_ss, kind) => ({rows: {
    CANDIDATE: [candidate('a','j1','contact-1','','INSTAGRAM'), candidate('b','j2','contact-1','','FACEBOOK'),
      candidate('c','j3','','observed-1','X')],
    JOB: [['j1','','','INSTAGRAM',,,,,,,,'{"aliases":["Example Name","DJ Example"]}']],
    EVIDENCE: [['e','c','DJ_ALIAS_MATCH','Observed DJ','','','SUPPORTING']]
  }[kind]});
  const cards = JSON.parse(JSON.stringify(t.c.mosGetContactReviewQueue().cards));
  assert.deepEqual(cards.map(card => [card.name, card.aliases, card.candidates.map(item => item.platform)]), [
    ['Example Name', ['DJ Example'], ['INSTAGRAM', 'FACEBOOK']],
    ['Observed DJ', [], ['X']]
  ]);
});

test('initializer requires explicit matching script anchor and never writes otherwise', () => {
  const t = fixture();
  assert.equal(t.c.mosInitializeDev().ok, false);
  assert.deepEqual(t.properties, {});
  t.properties.MOS_DEV_SCRIPT_ID = 'OTHER_SCRIPT';
  assert.equal(t.c.mosInitializeDev().ok, false);
  assert.equal(Object.keys(t.properties).length, 1);
});
test('initializer adds safe defaults once without replacing secrets, settings, bindings or checkpoints', () => {
  const t = fixture();
  Object.assign(t.properties, {MOS_DEV_SCRIPT_ID: 'DEV_SCRIPT_ID', OPENAI_API_KEY: 'opaque-private-value',
    OPENAI_EXTRACTION_MODEL: 'existing-model', PARSER_INPUT_FOLDER: 'existing-folder', MA_JOB_saved: 'checkpoint'});
  assert.equal(t.c.mosInitializeDev().ok, true);
  assert.equal(t.properties.OPENAI_EXTRACTION_MODEL, 'existing-model');
  assert.equal(t.properties.OPENAI_API_KEY, 'opaque-private-value');
  assert.equal(t.properties.PARSER_INPUT_FOLDER, 'existing-folder');
  assert.equal(t.properties.MA_JOB_saved, 'checkpoint');
  assert.equal(t.properties.MOS_PAID_EXPERIMENTS_ENABLED, 'false');
  assert.equal(t.c.mosInitializeDev().addedKeys.length, 0);
  assert.equal(t.reads.length, 0);
});
test('initializer refuses a production environment even with matching anchor and releases lock', () => {
  const t = fixture();Object.assign(t.properties, {MOS_DEV_SCRIPT_ID: 'DEV_SCRIPT_ID', MOS_ENVIRONMENT: 'PROD'});
  assert.equal(t.c.mosInitializeDev().ok, false);assert.equal(t.isLocked(), false);
});
test('missing setup is reported without opening resources', () => {
  const t = fixture();const r = t.c.mosValidateConfiguration();
  assert.equal(r.ready, false);assert.equal(r.offlineReady, true);assert.equal(t.reads.length, 0);
});
test('fully approved DEV resources validate using reads only and no key is needed', () => {
  const t = fixture();configure(t);const before = JSON.stringify(t.properties);
  const result = t.c.mosValidateConfiguration();
  assert.equal(result.ready, true);assert.equal(result.liveEnabled, false);
  assert.equal(t.reads.length, 6);assert.equal(JSON.stringify(t.properties), before);
  assert.ok(!JSON.stringify(result).includes('DEV_INPUT_FOLDER'));
});
for (const mutation of ['wrong-script', 'unapproved-id', 'duplicate-id', 'live-flag', 'unsafe-limit']) {
  test('invalid policy blocks all resource reads: ' + mutation, () => {
    const t = fixture();configure(t);
    if (mutation === 'wrong-script') t.context.ScriptApp.getScriptId = () => 'WRONG';
    if (mutation === 'unapproved-id') t.properties.PARSER_INPUT_FOLDER = 'UNAPPROVED_FOLDER';
    if (mutation === 'duplicate-id') {
      t.properties.PARSER_OUTPUT_FOLDER = t.properties.PARSER_INPUT_FOLDER;
      const a = JSON.parse(t.properties.MOS_APPROVED_DEV_RESOURCES);a.PARSER_OUTPUT_FOLDER = t.properties.PARSER_INPUT_FOLDER;
      t.properties.MOS_APPROVED_DEV_RESOURCES = JSON.stringify(a);
    }
    if (mutation === 'live-flag') t.properties.MOS_LIVE_OPERATIONS_ENABLED = 'true';
    if (mutation === 'unsafe-limit') t.properties.MA06_MAX_CONTACTS_PER_RUN = '1000';
    assert.equal(t.c.mosValidateConfiguration().ready, false);assert.equal(t.reads.length, 0);
  });
}
for (const kind of ['name', 'type', 'trashed', 'permission']) {
  test('resource metadata/read failure is safely reported: ' + kind, () => {
    const t = fixture();configure(t);
    t.context.DriveApp.getFileById = () => {
      if (kind === 'permission') throw Error('Bearer secret-private-value');
      return {getName: () => kind === 'name' ? 'Historical resource' : 'MOS DEV synthetic',
        getMimeType: () => kind === 'type' ? 'application/pdf' : 'application/vnd.google-apps.folder',
        isTrashed: () => kind === 'trashed'};
    };
    const result = t.c.mosValidateConfiguration();assert.equal(result.ready, false);
    assert.ok(!JSON.stringify(result).includes('secret-private-value'));
  });
}
test('malformed resource approval cannot cause reads or echo its content', () => {
  const t = fixture();configure(t);t.properties.MOS_APPROVED_DEV_RESOURCES = 'private-invalid-json';
  const result = t.c.mosValidateConfiguration();assert.equal(result.ready, false);
  assert.equal(t.reads.length, 0);assert.ok(!JSON.stringify(result).includes('private-invalid-json'));
});
test('all future workflows stay blocked even if an enable flag is set or live functions exist', () => {
  const t = fixture();t.properties.MOS_LIVE_OPERATIONS_ENABLED = 'true';
  for (const name of ['runMarketingAgent', 'runDJEnrichmentLive', 'runScripts']) t.c[name] = () => { throw Error('LIVE_CALLED'); };
  for (const workflow of t.c.mosListWorkflows().filter(w => w.id !== 'offline.demo')) {
    assert.equal(t.c.mosRunWorkflow(workflow.id).status, 'BLOCKED');
  }
  assert.equal(t.reads.length, 0);
});
test('unknown workflow and injected function names are not dispatched or echoed', () => {
  const t = fixture();for (const id of ['runMarketingAgent', '__proto__', 'Bearer confidential', null, {}]) {
    const result = t.c.mosRunWorkflow(id);assert.equal(result.workflowId, 'unknown');assert.equal(result.status, 'BLOCKED');
    assert.ok(!JSON.stringify(result).includes('confidential'));
  }
});
test('offline demonstration returns the contract with no Google resource/network calls or writes', () => {
  const t = fixture();const before = JSON.stringify(t.properties), result = t.c.mosRunWorkflow('offline.demo');
  assert.equal(result.schemaVersion, '1');assert.equal(result.status, 'PASSED');assert.equal(result.mode, 'offline');
  assert.ok(result.runId);assert.ok(result.startedAt);assert.ok(result.completedAt);
  assert.equal(result.metrics.apiCalls, 0);assert.equal(result.metrics.resourceWrites, 0);
  assert.equal(result.metrics.uniqueEvents, 2);assert.equal(t.reads.length, 0);
  assert.equal(JSON.stringify(t.properties), before);
});
test('redaction covers opaque configured keys, bearer/query tokens and nested adapter values', () => {
  const t = fixture();t.properties.OPENAI_API_KEY = 'opaque-private';t.properties.GEMINI_API_KEY = 'another-private';
  const raw = 'opaque-private another-private Bearer arbitrary-secret https://example.test?key=query-private sk-abcdefghijk';
  const result = t.c.mosResult_('offline.demo', 'FAILED', raw, 'time', [{message: raw, apiKey: 'unconfigured-secret'}]);
  const output = JSON.stringify(result);
  for (const secret of ['opaque-private', 'another-private', 'arbitrary-secret', 'query-private', 'sk-abcdefghijk', 'unconfigured-secret']) assert.ok(!output.includes(secret));
});
test('offline exception is generic and secret-free', () => {
  const t = fixture();t.c.mosOfflineDemo_ = () => { throw Error('Bearer confidential-exception'); };
  const result = t.c.mosRunWorkflow('offline.demo');assert.equal(result.status, 'FAILED');
  assert.ok(!JSON.stringify(result).includes('confidential-exception'));
});
test('HTML service serves static setup and browser renders with textContent', () => {
  const t = fixture();
  let template;
  t.c.ScriptApp = {getService: () => ({getUrl: () => 'https://script.google.com/macros/s/test/dev'})};
  t.c.HtmlService = {createTemplateFromFile: name => {
    assert.equal(name, 'Index');
    template = {evaluate: () => ({setTitle: title => ({addMetaTag: () => ({title})})})};
    return template;
  }};
  assert.ok(t.c.doGet().title.includes('DEV'));
  assert.equal(template.consoleUrl, 'https://script.google.com/macros/s/test/dev');
  assert.equal(template.initialView, 'overview');
  assert.ok(t.c.doGet({parameter:{workflow:'mlc'}}).title.includes('MLC Works'));
  assert.equal(template.initialView, 'mlc');
  t.c.doGet({parameter:{workflow:'../Config'}});
  assert.equal(template.initialView, 'overview');
  const html = require('../scripts/preview-mos-console.cjs').renderConsole();
  assert.ok(html.includes('textContent'));assert.ok(!html.includes('innerHTML'));
  assert.ok(html.includes("mosRunWorkflow('offline.demo')"));
});

test('contact review is blocked for a running report and a pending cancellation', () => {
  const t = fixture();
  configure(t);
  t.c.Session = {getActiveUser: () => ({getEmail: () => 'reviewer@example.test'})};
  for (const run of [{state:'RUNNING'}, {state:'CANCELLED', lease:{expiresAt:t.clock.now + 1000}}]) {
    t.properties.MOS_DOCUMENT_RUN = JSON.stringify(run);
    assert.throws(() => t.c.mosGetContactReviewQueue(), /CONTACT_REVIEW_BATCH_ACTIVE/);
    assert.throws(() => t.c.mosReviewContactCandidate('candidate','REJECT','Reviewed'), /CONTACT_REVIEW_BATCH_ACTIVE/);
  }
  t.properties.MOS_DOCUMENT_RUN = JSON.stringify({state:'PAUSED'});
  assert.doesNotThrow(() => t.c.mosRequireContactReviewIdle_());
});
