const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const src = readFileSync(join(__dirname, '../test-console/MlcDev.js'), 'utf8');
function context(utilities) {
  return runInNewContext(src + '\n({ fixture: mosMlcDemoFixture_, review: mosMlcReviewWorks_, xlsx: mosMlcDemoXlsx_ })',
    {Utilities: utilities});
}

test('MLC demo exports one new work with two writers and one primary recording', () => {
  const code = context();
  const works = code.review(code.fixture());
  assert.equal(works.length, 4);
  assert.equal(works[0].recordingCount, 2);
  assert.equal(works[0].controlledShare, 25);
  assert.equal(works[0].exportRows.length, 2);
  assert.equal(works[0].exportRows[0][19], 'USZZZ2600001');
  assert.equal(works[0].exportRows[1][0], '');
  assert.equal(works[0].exportRows[1][6], 'Sample');
  assert.equal(works[0].exportRows[1][19], '');
  assert.ok(works[1].issues.some(issue => issue.includes('claim')));
  assert.ok(works[2].issues.some(issue => issue.includes('lookup')));
  assert.ok(works[3].issues.some(issue => issue.includes('shares')));
});

test('recording metadata is optional, with title and artist paired when a recording is supplied', () => {
  const code = context();
  const rows = code.fixture();
  rows.Recordings = [];
  let work = code.review(rows)[0];
  assert.equal(work.exportRows.length, 2);
  assert.equal(work.exportRows[0].slice(17).join(''), '');

  rows.Recordings = [['TEST-001', 'Radio mix', 'Example artist', '', '', 'YES']];
  work = code.review(rows)[0];
  assert.equal(work.exportRows.length, 2);
  assert.equal(work.exportRows[0][19], '');

  rows.Recordings[0][2] = '';
  work = code.review(rows)[0];
  assert.equal(work.exportRows.length, 0);
  assert.ok(work.issues.some(issue => issue.includes('both recording title and artist')));
});

test('failed lookups, an existing code, and out-of-range shares are excluded', () => {
  const code = context();
  const rows = code.fixture();
  rows.Works[0][2] = 'LOOKUP_ERROR';
  assert.equal(code.review(rows)[0].exportRows.length, 0);
  rows.Works[0][2] = 'NEW_CONFIRMED';
  rows.Works[0][3] = 'DEMO-EXISTING';
  assert.equal(code.review(rows)[0].exportRows.length, 0);
  rows.Works[0][3] = '';
  rows['Writers & Shares'][0][7] = '101';
  assert.equal(code.review(rows)[0].exportRows.length, 0);
});

test('demo workbook preserves leading zeroes and stores spreadsheet formula-like text as a string', () => {
  const code = context({newBlob: (contents, type, name) => ({contents, name}),
    zip: (parts, name) => ({parts, name})});
  const rows = code.fixture();
  rows.Recordings[0][1] = '=1+2 & example';
  const workbook = code.xlsx(code.review(rows)[0].exportRows);
  const xml = workbook.parts.find(part => part.name.endsWith('/sheet1.xml')).contents;
  assert.equal(workbook.name, 'MLC-DEV-DO-NOT-UPLOAD.xlsx');
  assert.match(xml, /r="I2" t="inlineStr".*00000000001/);
  assert.match(xml, /r="R2" t="inlineStr".*=1\+2 &amp; example/);
  assert.match(xml, /r="Q2"><v>25<\/v>/);
  assert.ok(!xml.includes('<f>'));
});
