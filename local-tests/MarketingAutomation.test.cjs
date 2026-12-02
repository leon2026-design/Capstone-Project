const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {setup, BASE_HEADERS} = require('./support/marketingFixture.cjs');
const plain = v => JSON.parse(JSON.stringify(v));

function fixture() {
  const t = setup(['DJIdentityResolver.js', 'DJIdentityReview.js', 'DJEnrichment.js',
    'DJEnrichmentOpenAIProvider.js', 'DJEnrichmentLive.js', 'MarketingAgent.js', 'MarketingAutomation.js']);
  const p = t.properties, c = t.context;
  Object.assign(p, {OPENAI_API_KEY: 'LOCAL_ONLY', OPENAI_RESEARCH_MODEL: 'test-model',
    MA06_PLATFORMS: 'INSTAGRAM,TIKTOK'});
  const calls = [], triggers = [];
  let seq = 0;
  c.ScriptApp = {
    getProjectTriggers: () => [...triggers],
    deleteTrigger: trigger => triggers.splice(triggers.indexOf(trigger), 1),
    newTrigger: handler => ({timeBased() {return this}, everyMinutes(n) {assert.equal(n, handler === 'runMarketingAutomation' ? 1 : 5); return this},
      create() {const t = {getHandlerFunction: () => handler, id: ++seq}; triggers.push(t); return t}})
  };
  c.runMarketingAgent = () => {calls.push('REPORTS'); return {processed: 1}};
  c.runDJEnrichmentLive = options => {calls.push(['RESEARCH', plain(options)]); return {remainingQueued: 0}};
  c.djFollowUpSync = () => calls.push('FOLLOW_UP');
  c.marketingRefreshActionable_ = () => calls.push('REFRESH');
  c.marketingPublishResearch_ = () => calls.push('PUBLISH');
  c.logMarketingFailure_ = (...args) => calls.push(['ERROR', args[0]]);
  c.marketingAutomationContactIds_ = () => ['C1', 'C2'];
  return {...t, calls, triggers};
}

test('one installation replaces old worker timers; reinstall does not duplicate', () => {
  const t = fixture();
  t.context.ScriptApp.newTrigger('runScripts').timeBased().everyMinutes(5).create();
  t.context.ScriptApp.newTrigger('unrelatedHandler').timeBased().everyMinutes(5).create();
  t.context.installMarketingAutomation(); t.context.installMarketingAutomation();
  assert.deepEqual(t.triggers.map(t => t.getHandlerFunction()).sort(), ['runMarketingAutomation', 'unrelatedHandler']);
  assert.equal(t.properties.MARKETING_AUTOMATION_ENABLED, 'true');
});

test('scheduled phases alternate; cohort is automatic and no benchmark filter is changed', () => {
  const t = fixture(); t.properties.MA06_CONTACT_IDS = 'old-test-id';
  t.context.installMarketingAutomation();
  t.context.runMarketingAutomation(); t.context.runMarketingAutomation(); t.context.runMarketingAutomation();
  assert.deepEqual(t.calls, ['REPORTS', 'PUBLISH', ['RESEARCH', {contactIds: ['C1', 'C2']}],
    'FOLLOW_UP', 'REFRESH', 'PUBLISH', 'REPORTS', 'PUBLISH']);
  assert.equal(t.properties.MA06_CONTACT_IDS, 'old-test-id');
  assert.equal(t.properties.MA_AUTOMATION_LEASE, undefined);
});

test('report failure releases lease and research still gets its next turn', () => {
  const t = fixture(); t.context.installMarketingAutomation();
  t.context.runMarketingAgent = () => {throw Error('PDF failed')};
  assert.throws(() => t.context.runMarketingAutomation(), /PDF failed/);
  assert.equal(JSON.parse(t.properties.MA_AUTOMATION_LAST_RUN).outcome, 'ERROR');
  assert.equal(t.properties.MA_AUTOMATION_LEASE, undefined);
  assert.equal(t.context.runMarketingAutomation().phase, 'RESEARCH');
});

test('a live lease skips scheduled work; expired lease recovers without losing phase', () => {
  const t = fixture(); t.context.installMarketingAutomation();
  t.properties.MA_AUTOMATION_LEASE = JSON.stringify({id:'other',expiresAt:t.clock.now + 1000});
  assert.equal(t.context.runMarketingAutomation().skipped, true);
  assert.equal(t.calls.length, 0);
  t.clock.now += 1001;
  assert.equal(t.context.runMarketingAutomation().phase, 'REPORTS');
});

test('direct workers honor another scheduled execution lease', () => {
  const t = fixture();
  t.properties.MA_AUTOMATION_LEASE = JSON.stringify({id:'other',expiresAt:t.clock.now + 1000});
  assert.equal(t.context.marketingClaimRun_(), null);
  assert.equal(t.context.djEnrichmentLiveLease_(null), null);
});

test('stopping disables future work without clearing saved research or report state', () => {
  const t = fixture(); t.context.installMarketingAutomation();
  t.properties.MA_JOB_pdf = 'checkpoint';
  t.context.stopMarketingAutomation();
  assert.equal(t.context.runMarketingAutomation().skipped, true);
  assert.equal(t.triggers.length, 0); assert.equal(t.properties.MA_JOB_pdf, 'checkpoint');
});

test('benchmark database is blocked before installing timers or running research', () => {
  const t = fixture(); t.properties.BENCHMARK_ACTIVE_STATE = JSON.stringify({sourceId: 'DATABASE'});
  assert.throws(() => t.context.installMarketingAutomation(), /active benchmark/);
  assert.throws(() => t.context.runMarketingAutomation(), /active benchmark/);
  assert.equal(t.triggers.length, 0); assert.equal(t.calls.length, 0);
});

test('continuous automation does not bypass the MOS single-document request policy', () => {
  const t = fixture(); t.properties.MOS_DOCUMENT_TEST_ENABLED = 'true';
  assert.throws(() => t.context.installMarketingAutomation(), /single-document test controller/);
  assert.throws(() => t.context.runMarketingAutomation(), /single-document test controller/);
  assert.equal(t.triggers.length, 0); assert.equal(t.calls.length, 0);
});

test('explicit platforms and a usable request budget are required', () => {
  const t = fixture(); t.properties.MA06_PLATFORMS = 'INSTAGRAM,FAKE';
  assert.throws(() => t.context.installMarketingAutomation(), /supported platforms/);
  t.properties.MA06_PLATFORMS = 'INSTAGRAM'; t.properties.OPENAI_RESEARCH_TIMEOUT_SECONDS = '300';
  assert.throws(() => t.context.installMarketingAutomation(), /execution budget/);
  assert.equal(t.triggers.length, 0);
});

test('empty cohort does not call research', () => {
  const t = fixture(); t.context.marketingAutomationContactIds_ = () => [];
  t.context.installMarketingAutomation(); t.properties.MA_AUTOMATION_NEXT_PHASE = 'RESEARCH';
  t.context.runMarketingAutomation();
  assert.deepEqual(t.calls, ['FOLLOW_UP', 'REFRESH', 'PUBLISH']);
});

test('automatic selection includes resolved campaign contacts and excludes blank IDs/opt outs', () => {
  const t = fixture();
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'MarketingAutomation.js'), 'utf8')
    .match(/function marketingAutomationContactIds_\(db\) \{[\s\S]*?\n\}/)[0], t.context);
  t.context.djEnrichmentReadTargets = () => [{contactId:'C1'}, {contactId:'C2'}, {observationId:'pending'}];
  const tab = t.books.DATABASE.insertSheet('DJ_Actionable_Contacts');
  tab.rows = [['Contact ID'], ['C1'], ['C1'], [''], ['excluded']]; tab.maxRows = 5;
  assert.deepEqual(plain(t.context.marketingAutomationContactIds_(t.books.DATABASE)), ['C1']);
});

test('research summary deduplicates suggestions, retains evidence, and never self-verifies', () => {
  const t = fixture();
  const candidate = {'Contact ID':'C1',Platform:'INSTAGRAM','Candidate URL':'https://instagram.com/test',
    'Review Status':'PENDING_REVIEW','Source URL':'https://example.test/a'};
  const result = t.context.marketingResearchSummary_('C1',['INSTAGRAM','TIKTOK'], [],
    [candidate, {...candidate,'Source URL':'https://example.test/b'}], []);
  assert.match(result[0], /INSTAGRAM: CANDIDATES_NEED_REVIEW/);
  assert.match(result[0], /TIKTOK: WAITING_FOR_RESEARCH/);
  assert.equal(result[1], 'INSTAGRAM: https://instagram.com/test');
  assert.equal(result[2].split('\n').length, 2);
});

test('not-found and partial results remain explicit; verified profiles leave suggestions', () => {
  const t = fixture();
  const result = t.context.marketingResearchSummary_('C1',['INSTAGRAM','TIKTOK','FACEBOOK'], [
    {'Contact ID':'C1','Research Target':'TIKTOK','Job Status':'NOT_FOUND'},
    {'Contact ID':'C1','Research Target':'FACEBOOK','Job Status':'NEEDS_RESEARCH'}],
    [{'Contact ID':'C1',Platform:'INSTAGRAM','Candidate URL':'https://instagram.com/test','Review Status':'APPROVED_FOR_MA05'}],
    [{'Contact ID':'C1',Platform:'INSTAGRAM','Profile URL':'https://instagram.com/test','Verification Status':'VERIFIED'}]);
  assert.match(result[0], /INSTAGRAM: VERIFIED/); assert.match(result[0], /TIKTOK: NOT_FOUND/);
  assert.match(result[0], /FACEBOOK: NEEDS_RESEARCH/); assert.equal(result[1], '');
});

test('publishing clears stale research rows and preserves the existing contact columns', () => {
  const t = fixture();
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'MarketingAutomation.js'), 'utf8')
    .match(/function marketingPublishResearch_\(db\) \{[\s\S]*?\n\}/)[0], t.context);
  const headers = vm.runInContext('DJ_ACTIONABLE_HEADERS', t.context);
  const tab = t.books.DATABASE.insertSheet('DJ_Actionable_Contacts');
  tab.rows = [[...headers], ['C1','DJ One', ...Array(11).fill('')], [...Array(13).fill(''),'old status']];
  tab.maxRows = 3;
  t.context.marketingPublishResearch_(t.books.DATABASE);
  assert.equal(tab.rows[0][13], 'Research Status'); assert.equal(tab.rows[1][1], 'DJ One');
  assert.match(tab.rows[1][13], /WAITING_FOR_RESEARCH/);
  assert.equal(tab.rows[2][13], '');
});
