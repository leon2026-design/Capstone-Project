// Assemble the existing MOS DEV deployment from the shared source tree.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const root = path.resolve(__dirname, '..');
const consoleFiles = [
  'Bridge.js', 'Config.js', 'Console.js', 'DailyPickup.js', 'DocumentRun.js', 'Index.html', 'MlcDev.js', 'MlcDevPage.html',
  'StorageMaintenance.js', 'ConsoleStyles.html', 'ReportsView.html', 'DeveloperView.html',
];
const marketingFiles = [
  'apiInventory.js', 'Constants.js', 'ContactImporter.js', 'ContactMatcher.js',
  'ContactSafeMerge.js', 'DataExtractor.js', 'DJEngagementLinker.js', 'DJEnrichment.js',
  'DJEnrichmentLive.js', 'DJEnrichmentOpenAIProvider.js', 'DJFollowUpQueue.js',
  'DJIdentityResolver.js', 'DJIdentityReview.js', 'DJSocialProfileStore.js',
  'ImportIntegration.js', 'MarketingAgent.js', 'MarketingExtractionProvider.js', 'Parser.js',
];

function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--write')) {
    throw new Error('Usage: node scripts/stage-mos-console.cjs [--write]');
  }
  const dest = fs.realpathSync(path.join(os.homedir(), 'AppsScript', 'mos-dev-live'));
  const binding = JSON.parse(fs.readFileSync(path.join(dest, '.clasp.json'), 'utf8'));
  const rootBinding = JSON.parse(fs.readFileSync(path.join(root, '.clasp.json'), 'utf8'));
  if (!binding.scriptId || binding.scriptId === rootBinding.scriptId ||
      path.resolve(dest, binding.rootDir || '.') !== dest || dest === root ||
      dest.startsWith(root + path.sep)) {
    throw new Error('Expected a separate, flat MOS DEV deployment checkout outside the repository.');
  }
  fs.accessSync(path.join(dest, 'Configure.js'), fs.constants.R_OK);
  const manifestPath = path.join(dest, 'appsscript.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const scope = 'https://www.googleapis.com/auth/';
  if (manifest.webapp?.access !== 'MYSELF' || manifest.webapp?.executeAs !== 'USER_DEPLOYING' ||
      !['drive', 'spreadsheets', 'script.external_request'].every(s => manifest.oauthScopes?.includes(scope + s))) {
    throw new Error('Expected the existing owner-only MOS DEV document console manifest.');
  }

  const staged = new Map();
  for (const name of marketingFiles) staged.set(name, fs.readFileSync(path.join(root, name)));
  for (const name of consoleFiles) staged.set(name, fs.readFileSync(path.join(root, 'test-console', name)));
  if (!manifest.oauthScopes.includes(scope + 'script.scriptapp')) {
    manifest.oauthScopes.push(scope + 'script.scriptapp');
  }
  if (!manifest.oauthScopes.includes(scope + 'userinfo.email')) {
    manifest.oauthScopes.push(scope + 'userinfo.email');
  }
  const currentManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.oauthScopes.length !== currentManifest.oauthScopes.length) {
    staged.set('appsscript.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  }
  const changes = [];
  for (const [name, bytes] of staged) {
    const target = path.join(dest, name);
    if (fs.existsSync(target) && bytes.equals(fs.readFileSync(target))) continue;
    changes.push(name);
  }
  console.log('Deployment directory:', dest);
  console.log('Changed files:', changes.join(', ') || 'none');
  if (!args.includes('--write')) return;
  for (const name of changes) fs.writeFileSync(path.join(dest, name), staged.get(name));
}

try {
  main();
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
