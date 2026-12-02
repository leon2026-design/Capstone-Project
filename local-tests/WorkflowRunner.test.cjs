const test = require('node:test');
const assert = require('node:assert/strict');
const { options, safeEnv, plan, counts, consoleResult } = require('../scripts/test-suite.cjs');

test('runner rejects unknown workflows, modes, and all live research requests', () => {
  for (const args of [['prod'], ['audio', '--mode', 'paid'], ['market', '--live-research'], ['audio', '--destination', 'https://example.com']]) {
    assert.throws(() => options(args));
  }
});
test('market stays independent; audio uses fixed local mock demo and quick Chromium', () => {
  assert.equal(plan(options(['market'])).length, 1);
  const audio = plan(options(['audio']));
  assert.equal(audio.length, 3);
  assert.ok(audio[1].args.includes('--project=chromium'));
  assert.ok(audio[2].args.includes('scripts/mb11Demo.ts'));
  assert.ok(!plan(options(['audio', '--mode', 'full']))[1].args.some(v => v.startsWith('--project')));
});
test('integrated schedules both suites without inventing a handoff or a rights submission', () => {
  const steps = plan(options(['integrated']));
  assert.equal(steps.length, 4);
  assert.equal(steps[0].id, 'market-regression');
});
test('child environment excludes credentials and injected Node options', () => {
  assert.deepEqual(safeEnv({ PATH: 'bin', OPENAI_API_KEY: 'secret', GOOGLE_APPLICATION_CREDENTIALS: 'private',
    SOME_TOKEN: 'token', NODE_OPTIONS: '--require bad.js', NODE_TEST_CONTEXT: 'child-v8', API_PASSWORD: 'password' }), { PATH: 'bin' });
});
test('an empty or recursively skipped Node invocation cannot be reported as passing', () => {
  assert.throws(()=>counts('node','node:test run() is being called recursively; skipping running files'));
  assert.throws(()=>counts('node','# tests 0\n# pass 0\n# fail 0'));
});
test('counts distinguish unique source cases from cross-browser executions', () => {
  const output = JSON.stringify({ stats: { expected: 3, unexpected: 0, skipped: 0, flaky: 0 },
    suites: [{ specs: [{ file: 'one.spec.ts', line: 1, column: 1, title: 'one',
      tests: [{ results: [{}] }, { results: [{}] }, { results: [{}] }] }] }] });
  assert.deepEqual(counts('playwright', output), { uniqueCases: 1, executions: 3, passed: 3, failed: 0,
    skipped: 0, flaky: 0, basis: 'Distinct source cases versus non-skipped browser executions; retries disabled.' });
  assert.equal(counts('node', '# tests 12\n# pass 11\n# fail 0\n# skipped 1').passed, 11);
});
test('console adapter preserves blocked validation without claiming a failed test', () => {
  const result = consoleResult({ runId: 'fixture', workflowId: 'integrated', mode: 'quick', status: 'PARTIAL',
    checks: [{ id: 'sample', status: 'BLOCKED', counts: null }], metrics: { paidApiCalls: 0 }, decisions: [], connections: [] });
  assert.equal(result.schemaVersion, '1');
  assert.equal(result.mode, 'offline');
  assert.equal(result.status, 'BLOCKED');
  assert.equal(result.errors.length, 0);
  assert.equal(result.checks[0].passed, false);
});
