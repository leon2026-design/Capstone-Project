const { spawnSync } = require('node:child_process');
const { lstatSync } = require('node:fs');
const { resolve } = require('node:path');

const root = resolve(__dirname, '..');

function run(script, ...args) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`${script} stopped with ${result.signal || `exit code ${result.status}`}.`);
}

try {
  if (Number(process.versions.node.split('.')[0]) < 22) throw Error('Install Node.js 22 or later and reopen your terminal.');
  if (!process.env.npm_execpath) throw Error('Run npm run audio:prepare from the mediabase-agent folder.');
  if (lstatSync(resolve(root, 'node_modules'), { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw Error('Use a release folder with its own dependencies. This folder links to another installation.');
  }
  run(process.env.npm_execpath, 'ci', '--include=dev', '--no-audit', '--no-fund');
  run(require.resolve('@playwright/test/cli'), 'install', 'chromium');
  run(process.env.npm_execpath, 'run', 'audio:check');
} catch (error) {
  console.error(`MOS Audio Intake setup stopped. ${error.message}`);
  process.exitCode = 1;
}
