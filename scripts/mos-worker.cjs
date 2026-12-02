#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {spawn, spawnSync} = require('node:child_process');
const contract = require('../test-console/Bridge.js');
const {safeEnv} = require('./test-suite.cjs');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function validateConfig(c) {
  if (!c || c.environment !== 'DEV' || ![c.scriptId, c.folderId, c.parentId].every(v => typeof v === 'string' && /^[\w-]{10,}$/.test(v)) ||
    c.folderId === c.parentId || !path.isAbsolute(c.repoRoot || '') || !['token-env', 'clasp-dev'].includes(c.authMode) ||
    c.authMode === 'clasp-dev' && !path.isAbsolute(c.authFile || '')) throw Error('INVALID_WORKER_CONFIGURATION');
  return c;
}

function tokenProvider(config) {
  let cached, expires = 0;
  return async () => {
    if (config.authMode === 'token-env') {
      if (!process.env.MOS_GOOGLE_ACCESS_TOKEN) throw Error('GOOGLE_AUTHORIZATION_REQUIRED');
      return process.env.MOS_GOOGLE_ACCESS_TOKEN;
    }
    if (cached && Date.now() < expires) return cached;
    const saved = JSON.parse(fs.readFileSync(config.authFile, 'utf8')).tokens?.default;
    if (!saved?.refresh_token) throw Error('GOOGLE_AUTHORIZATION_REQUIRED');
    const r = await fetch('https://oauth2.googleapis.com/token', {method: 'POST', signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({client_id: saved.client_id, client_secret: saved.client_secret,
        refresh_token: saved.refresh_token, grant_type: 'refresh_token'})});
    const auth = await r.json();
    if (!r.ok || !auth.access_token) throw Error('GOOGLE_AUTHORIZATION_REQUIRED');
    cached = auth.access_token; expires = Date.now() + Math.max(0, Number(auth.expires_in || 300) - 60) * 1000;
    return cached;
  };
}

class DriveBridge {
  constructor(config, token) { this.config = config; this.token = token; }
  async request(route, options = {}) {
    const r = await fetch('https://www.googleapis.com/' + route, {...options, redirect: 'error',
      signal: AbortSignal.timeout(20000), headers: {...options.headers, Authorization: 'Bearer ' + await this.token()}});
    if (!r.ok) throw Error('DRIVE_HTTP_' + r.status);
    return r.status === 204 ? null : r.json();
  }
  async meta(id) {
    if (!/^[\w-]{10,}$/.test(id)) throw Error('INVALID_DRIVE_BINDING');
    return this.request(`drive/v3/files/${id}?fields=id,name,mimeType,parents,description,size,trashed,capabilities(canAddChildren)&supportsAllDrives=true`);
  }
  async preflight() {
    const folder = await this.meta(this.config.folderId);
    if (folder.trashed || folder.name !== 'MOS DEV Test Bridge' || folder.mimeType !== 'application/vnd.google-apps.folder' ||
      !folder.parents?.includes(this.config.parentId) || !folder.capabilities?.canAddChildren) throw Error('BRIDGE_FOLDER_NOT_APPROVED_OR_NOT_WRITABLE');
    const repo = spawnSync('git', ['rev-parse', '--show-toplevel'], {cwd: this.config.repoRoot, encoding: 'utf8', windowsHide: true});
    if (repo.status !== 0 || path.resolve(repo.stdout.trim()) !== path.resolve(this.config.repoRoot) ||
      !fs.existsSync(path.join(this.config.repoRoot, 'scripts', 'test-suite.cjs'))) throw Error('TRUSTED_REPOSITORY_REQUIRED');
  }
  async list() {
    const q = encodeURIComponent(`'${this.config.folderId}' in parents and trashed = false`);
    const data = await this.request(`drive/v3/files?q=${q}&fields=files(id,name,mimeType,parents,description,size),nextPageToken&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true`);
    if (data.nextPageToken) throw Error('BRIDGE_ARCHIVE_COMPLETED_RUNS');
    return data.files || [];
  }
  async bound(id, prefix) {
    const file = await this.meta(id);
    if (file.trashed || !file.parents?.includes(this.config.folderId) || !file.name.startsWith(prefix)) throw Error('DRIVE_FILE_BINDING_MISMATCH');
    return file;
  }
  async read(id) {
    const file = await this.bound(id, 'job-');
    if (Number(file.size) > 12000) throw Error('INVALID_TEST_JOB');
    return this.request(`drive/v3/files/${id}?alt=media&supportsAllDrives=true`);
  }
  async description(id, value) {
    await this.bound(id, 'job-');
    return this.request(`drive/v3/files/${id}?supportsAllDrives=true&fields=id`, {
      method: 'PATCH', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({description: JSON.stringify(value)})});
  }
  async create(name, value) {
    if (!/^(?:worker|result)-[a-f0-9-]+\.json$/i.test(name)) throw Error('INVALID_OUTPUT_NAME');
    const boundary = 'mos-' + randomUUID();
    const metadata = {name, mimeType: 'application/json', parents: [this.config.folderId]};
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(value)}\r\n--${boundary}--`;
    // Never blindly retry a create whose response is lost; preserve ambiguity for inspection.
    return this.request('upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id', {
      method: 'POST', headers: {'Content-Type': 'multipart/related; boundary=' + boundary}, body});
  }
  async heartbeat(id, value) {
    await this.bound(id, 'worker-');
    return this.request(`upload/drive/v3/files/${id}?uploadType=media&supportsAllDrives=true&fields=id`, {
      method: 'PATCH', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(value)});
  }
}

function failedResult(job) {
  return {schemaVersion: '1', workflowId: 'local.' + job.workflow, mode: 'offline', testMode: job.mode,
    runId: randomUUID(), status: 'FAILED', checks: [{code: 'worker-execution', status: 'FAILED', passed: false}],
    metrics: {paidApiCalls: 0, productionWrites: 0}};
}

async function processJob({drive, config, workerId, file, run = runSuite}) {
  const state = JSON.parse(file.description || '{}');
  if (state.state !== 'DISPATCHED' || state.workerId !== workerId) return false;
  if (!file.parents?.includes(config.folderId)) throw Error('DRIVE_FILE_BINDING_MISMATCH');
  const job = contract.job(await drive.read(file.id), config.scriptId, Date.now());
  if (file.name !== 'job-' + job.jobId + '.json') throw Error('INVALID_TEST_JOB');
  const update = (status, stage, extra = {}) => drive.description(file.id, {
    state: status, workerId, stage, updatedAt: new Date().toISOString(), ...extra});
  // Ownership is assigned exactly once by Apps Script under its script lock.
  // No Drive listing/write is treated as an atomic claim, and stale jobs are never reclaimed.
  await update('RUNNING', 'STARTING');
  let updates = Promise.resolve(), result;
  try {
    result = contract.result(await run(config, job, stage => {
      updates = updates.then(() => update('RUNNING', stage)).catch(() => {});
    }), job);
  } catch (_) { result = contract.result(failedResult(job), job); }
  await updates;
  const saved = await drive.create('result-' + job.jobId + '.json', result);
  const status = result.status === 'BLOCKED' && job.workflow === 'integrated' ? 'PARTIAL' : result.status;
  await update(status, 'COMPLETE', {resultFileId: saved.id});
  return true;
}

async function runSuite(config, job, progress) {
  const base = path.join(config.repoRoot, '.suite-results', 'bridge', job.jobId);
  if (fs.existsSync(base)) throw Error('EXISTING_RECEIPT_REQUIRES_REVIEW');
  fs.mkdirSync(base, {recursive: true});
  const log = fs.createWriteStream(path.join(base, 'worker.log'));
  let line = '';
  const child = spawn(process.execPath, [path.join(config.repoRoot, 'scripts', 'test-suite.cjs'), job.workflow,
    '--mode', job.mode, '--output', base], {cwd: config.repoRoot, shell: false, windowsHide: true, env: safeEnv(process.env)});
  const timer = setTimeout(() => {
    if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {windowsHide: true});
    else child.kill('SIGTERM');
  }, 30 * 60 * 1000);
  child.stdout.on('data', data => {
    log.write(data); line += data.toString();
    const lines = line.split(/\r?\n/); line = lines.pop();
    for (const text of lines) {
      const match = text.match(/^(?:RUN|PASSED|FAILED|BLOCKED) ([a-z][a-z-]{1,64})(?: |$)/);
      if (match) progress(match[1]);
    }
  });
  child.stderr.on('data', data => log.write(data));
  let exit;
  try { exit = await new Promise((resolve, reject) => {child.once('error', reject);child.once('close', resolve);}); }
  finally { clearTimeout(timer); await new Promise(resolve => log.end(resolve)); }
  if (![0, 1, 2].includes(exit)) throw Error('WORKER_EXECUTION_FAILED');
  const runs = fs.readdirSync(base).filter(name => /^run-[\w-]+$/.test(name));
  if (runs.length !== 1) throw Error('WORKER_RECEIPT_MISSING');
  const result = JSON.parse(fs.readFileSync(path.join(base, runs[0], 'console-result.json'), 'utf8'));
  if (exit === 1 && result.status !== 'FAILED') throw Error('WORKER_EXIT_MISMATCH');
  return result;
}

async function main() {
  const args = process.argv.slice(2);
  if (!['--config'].includes(args[0]) || !args[1] || args.slice(2).some(a => !['--once'].includes(a))) throw Error('Usage: node scripts/mos-worker.cjs --config ABSOLUTE_PRIVATE_CONFIG [--once]');
  if (!path.isAbsolute(args[1])) throw Error('ABSOLUTE_PRIVATE_CONFIG_REQUIRED');
  const config = validateConfig(JSON.parse(fs.readFileSync(args[1], 'utf8')));
  const drive = new DriveBridge(config, tokenProvider(config));
  await drive.preflight();
  const workerId = randomUUID(), lockPath = path.join(config.repoRoot, '.suite-results', 'mos-worker.lock');
  fs.mkdirSync(path.dirname(lockPath), {recursive: true});
  const lock = fs.openSync(lockPath, 'wx'); fs.writeFileSync(lock, JSON.stringify({pid: process.pid, workerId})); fs.closeSync(lock);
  let busy = false, stopping = false, pulse, heartbeatId;
  process.once('SIGINT', () => {stopping = true;});
  process.once('SIGTERM', () => {stopping = true;});
  const heartbeat = () => ({protocol: 1, scriptId: config.scriptId, workerId,
    state: busy ? 'BUSY' : 'READY', updatedAt: new Date().toISOString()});
  try {
    heartbeatId = (await drive.create('worker-' + workerId + '.json', heartbeat())).id;
    let pulsing = false;
    pulse = setInterval(async () => {
      if (pulsing) return; pulsing = true;
      try { await drive.heartbeat(heartbeatId, heartbeat()); } catch (_) { /* UI reports stale/offline after 90 seconds. */ }
      finally {pulsing = false;}
    }, 15000);
    console.log('MOS DEV worker ready. Offline tests and loopback mock only. Keep this process running.');
    do {
      for (const file of await drive.list()) {
        if (!/^job-[a-f0-9-]+\.json$/i.test(file.name)) continue;
        let state; try {state = JSON.parse(file.description || '{}');} catch {continue;}
        if (state.state !== 'DISPATCHED' || state.workerId !== workerId) continue;
        busy = true; await drive.heartbeat(heartbeatId, heartbeat());
        await processJob({drive, config, workerId, file});
        busy = false; await drive.heartbeat(heartbeatId, heartbeat());
        console.log('Test job completed; shared result published.');
      }
      if (args.includes('--once') || stopping) break;
      await wait(5000);
    } while (!stopping);
  } finally {
    clearInterval(pulse);
    if (heartbeatId) {
      try { await drive.heartbeat(heartbeatId, {...heartbeat(), updatedAt: new Date(0).toISOString()}); } catch (_) {}
    }
    fs.unlinkSync(lockPath);
  }
}
module.exports = {validateConfig, processJob, runSuite, failedResult, DriveBridge};
if (require.main === module) main().catch(() => {console.error('MOS_WORKER_FAILED: check private configuration, folder access, credentials and local receipts. No automatic replay was attempted.');process.exitCode = 1;});
