const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
test('recommendation fixture ranks format fit, excludes talk, and never claims verified confidence', () => {
  const c = vm.createContext({ console: { log() {} } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../RecommendationScoring.js'), 'utf8'), c);
  const result = c.demoPhase1Recommendations();
  assert.equal(result.recommendations.length, 2);
  assert.equal(result.skipped.length, 1);
  assert.ok(result.recommendations[0].recommendationScore > result.recommendations[1].recommendationScore);
  assert.ok(result.recommendations.every(r => r.confidenceLevel === 'Low'));
  assert.match(result.recommendations[0].reviewNotes, /supporting source URL is needed/);
});
