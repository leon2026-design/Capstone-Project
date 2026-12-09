#!/usr/bin/env node
'use strict';
// Fixed, offline commands only. Never loads .env, clasp, or Google configuration.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const MB = path.join(ROOT, 'mediabase-agent');
const QUICK_MARKET = [
  'MarketingIntegration.test.cjs', 'ParserAutomaticIntegration.test.cjs',
  'MA04.test.cjs', 'DJIdentityResolver.test.cjs', 'DJDiscovery.test.cjs',
  'DJEnrichmentOpenAI.test.cjs', 'DJSocialProfileStore.test.cjs',
  'RecommendationOutput.test.cjs', 'RecommendationAssertions.test.cjs'
];
const QUICK_AUDIO = ['audio-preparation', 'wav-preparation', 'client-metadata-contract',
  'audio-matching', 'mb10-submission', 'sample-audit', 'version-designation', 'suite-runner'];

function options(args) {
  const result = { workflow: args[0] || 'integrated', mode: 'quick' };
  if (!['market', 'audio', 'integrated'].includes(result.workflow)) throw Error('Choose market, audio, or integrated.');
  for (let i = 1; i < args.length; i++) {
    const key = args[i];
    if (key === '--live-research') throw Error('LIVE_RESEARCH_DISABLED: separate reviewed cohort, credentials and paid-run approval required.');
    if (!['--mode', '--audio', '--output'].includes(key) || !args[i + 1]) throw Error('Use --mode quick|full, --audio FILE, --output DIRECTORY.');
    result[key.slice(2)] = args[++i];
  }
  if (!['quick', 'full'].includes(result.mode)) throw Error('Mode must be quick or full.');
  if (result.audio && result.workflow === 'market') throw Error('--audio requires audio or integrated.');
  if (result.output && !path.isAbsolute(result.output)) throw Error('--output must be an absolute directory.');
  return result;
}

// Strip credential and Node test overrides before starting a fixture suite in a child process.
function safeEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) =>
    !/key|token|secret|password|credential|^NODE_OPTIONS$|^NODE_TEST_|^OPENAI|^GEMINI|^GOOGLE_APPLICATION|^PLAYWRIGHT_HTML_OPEN$/i.test(key)));
}

function plan(o) {
  const steps = [];
  if (o.workflow !== 'audio') {
    const names = o.mode === 'full'
      ? fs.readdirSync(path.join(ROOT, 'local-tests')).filter(n => n.endsWith('.cjs')).sort()
      : QUICK_MARKET;
    steps.push({ id: 'market-regression', kind: 'node', cwd: ROOT,
      args: ['--test', '--test-reporter=tap', ...names.map(n => path.join('local-tests', n))] });
  }
  if (o.workflow !== 'market') {
    steps.push({ id: 'audio-typecheck', kind: 'typecheck', cwd: MB,
      args: ['node_modules/typescript/bin/tsc', '--noEmit'] });
    steps.push({ id: 'audio-regression', kind: 'playwright', cwd: MB,
      args: ['node_modules/@playwright/test/cli.js', 'test',
        ...(o.mode === 'quick' ? QUICK_AUDIO.map(n => `tests/${n}.spec.ts`) : []),
        ...(o.mode === 'quick' ? ['--project=chromium'] : []),
        '--workers=2', '--retries=0', '--reporter=json'] });
    steps.push({ id: 'audio-mock-demo', kind: 'demo', cwd: MB,
      args: ['node_modules/tsx/dist/cli.mjs', 'scripts/mb11Demo.ts'] });
    if (o.audio) steps.push({ id: 'real-audio-roundtrip', kind: 'sample', cwd: MB,
      args: ['node_modules/tsx/dist/cli.mjs', 'scripts/sampleRoundtrip.ts', path.resolve(o.audio)] });
  }
  return steps;
}

function counts(kind, output) {
  if (kind === 'node') {
    const number = name => Number(output.match(new RegExp('^# ' + name + ' (\\d+)', 'm'))?.[1] || 0);
    if (!number('tests')) throw Error('NO_TEST_EXECUTIONS_RECORDED');
    return { reportedTests: number('tests'), passed: number('pass'), failed: number('fail'), skipped: number('skipped'),
      basis: 'Node TAP; legacy assertion scripts are counted as file tests, not individual assertions.' };
  }
  if (kind === 'playwright') {
    const parsed = JSON.parse(output);
    let executions = 0, unique = new Set();
    function visit(suites) {
      for (const suite of suites || []) {
        for (const spec of suite.specs || []) {
          unique.add(`${spec.file}:${spec.line}:${spec.column}:${spec.title}`);
          for (const test of spec.tests || []) executions += (test.results || []).filter(r => r.status !== 'skipped').length;
        }
        visit(suite.suites);
      }
    }
    visit(parsed.suites);
    return { uniqueCases: unique.size, executions, passed: parsed.stats.expected,
      failed: parsed.stats.unexpected, skipped: parsed.stats.skipped, flaky: parsed.stats.flaky,
      basis: 'Distinct source cases versus non-skipped browser executions; retries disabled.' };
  }
  return null;
}

function consoleResult(report) {
  return { schemaVersion: '1', runId: report.runId, workflowId: `local.${report.workflowId}`,
    mode: 'offline', testMode: report.mode, status: report.status === 'PARTIAL' ? 'BLOCKED' : report.status,
    startedAt: report.startedAt, completedAt: report.completedAt, summary: 'LOCAL_VALIDATION_' + report.status,
    checks: report.checks.map(c => ({ code: c.id, passed: c.status === 'PASSED', status: c.status, counts: c.counts })),
    metrics: report.metrics, artifacts: report.checks.map(c => ({ path: c.id + '.log', type: 'local-log' })),
    errors: report.checks.filter(c => c.status === 'FAILED').map(c => ({ code: c.id, message: 'See the local execution log.' })),
    decisions: report.decisions, connections: report.connections };
}

function run(o) {
  const runId = randomUUID(), startedAt = new Date().toISOString();
  const outputRoot = o.output || path.join(ROOT, '.suite-results');
  fs.mkdirSync(outputRoot, { recursive: true });
  const directory = fs.mkdtempSync(path.join(outputRoot, 'run-'));
  const checks = [], metrics = { paidApiCalls: 0, productionWrites: 0 };
  for (const step of plan(o)) {
    console.log(`RUN ${step.id} (${o.mode}; fixtures/local mock${step.kind === 'sample' ? ' + supplied real audio' : ''})`);
    const result = spawnSync(process.execPath, step.args, {
      cwd: step.cwd, env: { ...safeEnv(process.env), PLAYWRIGHT_HTML_OPEN: 'never' },
      encoding: 'utf8', maxBuffer: 32 * 1024 * 1024
    });
    const stdout = result.stdout || '', stderr = result.stderr || '';
    fs.writeFileSync(path.join(directory, `${step.id}.log`), stdout + '\n' + stderr);
    let detail = null, parseError = false;
    try { detail = counts(step.kind, stdout); } catch { parseError = true; }
    const sample = step.kind === 'sample' && result.status === 0 ? JSON.parse(stdout) : null;
    const status = result.status === 0 && !parseError ? (sample?.status || 'PASSED') : 'FAILED';
    checks.push({ id: step.id, status, method: step.kind === 'sample' ? 'real-file local roundtrip' : 'fixtures/local mock',
      counts: detail, evidence: sample, exitCode: result.status, errorCode: result.error?.code || (parseError ? 'REPORT_PARSE_FAILED' : null) });
    console.log(`${status} ${step.id}${detail ? ' ' + JSON.stringify(detail) : ''}${sample?.reason ? ' ' + sample.reason : ''}`);
  }
  const decisions = [];
  if (o.workflow !== 'market') {
    decisions.push('Brad: Tag Editor/version, publisher and content-rating mappings, actual destination compatibility remain unvalidated.');
    if (!o.audio) decisions.push('Real audio roundtrip NOT RUN: add --audio with an explicit local sample path.');
  }
  const connections = o.workflow === 'integrated'
    ? [{ id: 'market-to-audio', status: 'NOT_IMPLEMENTED', note: 'Runs both independent suites; no end-to-end handoff exists.' }]
    : [];
  const report = { schemaVersion: '1', runId, workflowId: o.workflow, mode: o.mode,
    status: checks.some(c => c.status === 'FAILED') ? 'FAILED' :
      checks.some(c => c.status === 'BLOCKED') || connections.length ? 'PARTIAL' : 'PASSED',
    startedAt, completedAt: new Date().toISOString(), checks, metrics, decisions, connections,
    rightsRegistration: 'PREPARATION_ONLY_TEMPLATE_PENDING',
    sharedDrive: 'No Google access. Upload reviewed reports manually to the team Capstone folder; desktop paths are development inputs only.' };
  fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(directory, 'console-result.json'), JSON.stringify(consoleResult(report), null, 2));
  console.log(`\n${report.status}: tested scope only. Report: ${path.join(directory, 'result.json')}`);
  for (const decision of decisions) console.log(`VALIDATION / DECISION: ${decision}`);
  for (const connection of connections) console.log(`CONNECTION ${connection.id}: ${connection.status}`);
  return report;
}

module.exports = { options, safeEnv, plan, counts, consoleResult, run };
if (require.main === module) {
  try { const result = run(options(process.argv.slice(2))); process.exitCode = result.status === 'FAILED' ? 1 : result.status === 'PARTIAL' ? 2 : 0; }
  catch (error) { console.error(error.message); process.exitCode = 2; }
}
