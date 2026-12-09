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

test('real single-work export requires verified inputs and preserves the exact claimed share', () => {
  const row = runInNewContext(src + '\nmosMlcRegistrationRow_');
  const draft = {reviewed:true, title:'New release', first:'Example', last:'Writer',
    writerIpi:'00123456789', publisher:'Example publishing', publisherIpi:'00987654321',
    role:'CA', share:'17.25', track:'', artist:'', iswc:'', isrc:''};
  const result = row(draft);
  assert.equal(result[0], draft.title);
  assert.equal(result[8], draft.writerIpi);
  assert.equal(result[12], draft.publisherIpi);
  assert.equal(result[16], 17.25);
  for (const invalid of [{reviewed:false},{publisherIpi:''},{share:'101'},{track:'Missing artist'},{role:'PA'}]) {
    assert.throws(() => row({...draft, ...invalid}));
  }
});

const reviewImport = runInNewContext(src + '\nmosMlcReviewImport_');
const importHeaders = ['Work Title', 'Work ID', 'Writer Last Name', 'Writer IPI', 'Writer Role Code',
  'Publisher', 'Publisher IPI', 'Collection Share', 'MLC Song Code', 'Recording Title', 'Recording Artist'];
function importRows(...records) {
  return [importHeaders, ...records].map((values, i) => ({
    number: i + 1,
    cells: Object.fromEntries(values.map((value, j) =>
      [String.fromCharCode(65 + j), typeof value === 'string' ? {value} : value]))
  }));
}
const song = ['First Song', 'W1', 'Writer', '00123456789', 'CA', 'Publisher', '00987654321', '25'];

test('MLC bulk review preserves leading zeros, percentage cells and grouped writers', () => {
  const result = reviewImport('Works', importRows(
    [...song.slice(0, 7), {value: '0.15', percentage: true}],
    ['', 'W1', 'Co-writer', '00888888888', 'C'],
    ['Second Song', 'W2', ...song.slice(2, 7), '17.25%']
  ));
  assert.equal(result.ready, true);
  assert.equal(result.works.length, 2);
  assert.equal(result.exportRows.length, 3);
  assert.equal(result.exportRows[0][8], '00123456789');
  assert.equal(result.exportRows[0][12], '00987654321');
  assert.equal(result.exportRows[0][16], 15);
  assert.equal(result.exportRows[1][0], '');
  assert.equal(result.exportRows[2][16], 17.25);
});

test('MLC bulk review flags invalid rows before export', () => {
  const result = reviewImport('Works', importRows(
    [...song.slice(0, 6), '', '101', '', 'Missing artist'],
    ['Second Song', 'W2', ...song.slice(2), 'ALREADY-REGISTERED'],
    [{value: 'Formula title', formula: true}, 'W3', ...song.slice(2)],
    ['First Song', 'W4', ...song.slice(2)]
  ));
  assert.equal(result.ready, false);
  assert.equal(result.exportRows.length, 0);
  assert.match(result.works[0].issues.join(' '), /Row 2:.*collection share.*both recording title and artist/);
  assert.match(result.works[1].issues.join(' '), /Existing work/);
  assert.match(result.works[2].issues.join(' '), /formulas/);
  assert.match(result.works[3].issues.join(' '), /repeated work title/);
});

test('MLC bulk review rejects missing headers, empty lists, and oversized batches', () => {
  assert.throws(() => reviewImport('Works', importRows().map(row => ({...row, cells: {}}))), /Missing columns/);
  assert.throws(() => reviewImport('Works', importRows()), /at least one work/);
  assert.throws(() => reviewImport('Works', importRows(...Array(301).fill(song))), /at most 300/);
});
