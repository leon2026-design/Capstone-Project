const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {Book, Sheet} = require('./support/marketingFixture.cjs');

const headers = ['Timestamp', 'Stage', 'Source ID', 'Error'];
const day = 86400000;
const now = Date.UTC(2026, 11, 6);

function fixture() {
  const log = new Sheet('Marketing_Run_Log', 1, [headers,
    [new Date(now - 45 * day), 'REPORT', 'pdf-old-1', 'First error'],
    [new Date(now - 31 * day), 'REPORT', 'pdf-old-2', 'Second error'],
    [new Date(now - 29 * day), 'REPORT', 'pdf-new', 'Recent error']]);
  const master = new Sheet('Master_Contacts', 2, [['Contact ID'], ['CT-1']]);
  log.deleteRows = (start, count) => { log.rows.splice(start - 1, count); log.maxRows -= count; };
  const getRange = log.getRange.bind(log);
  log.getRange = (...args) => Object.assign(getRange(...args), {getNotes: () => [[]]});
  const db = new Book('database', [log, master]);
  db.getSpreadsheetTimeZone = () => 'America/New_York';
  const source = new Book('extraction', [new Sheet('Report', 3, [['Contact'], ['DJ']])]);
  const ctx = {db, source, p: {MOS_SHARED_PROJECT_FOLDER_ID: 'shared'}};
  const books = new Map([[db.id, db], [source.id, source]]);
  const files = new Map(), properties = new Map();
  const iterator = values => ({hasNext: () => values.length > 0, next: () => values.shift()});
  const folder = {getId: () => 'shared', isTrashed: () => false,
    getFilesByName: name => iterator([...files.values()].filter(file => file.getName() === name && file.parent === 'shared'))};
  const p = {getProperty: key => properties.get(key) ?? null, setProperty: (key, value) => properties.set(key, value),
    deleteProperty: key => properties.delete(key)};
  let uuid = 0, created = 0;
  const context = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    MARKETING_ERROR_HEADERS: headers, MOS_PICKUP: {clock: 'daily', ticket: 'ticket'},
    MARKETING_RUN_LEASE: 'marketing-lease', DJ_ENRICHMENT_LIVE_LEASE: 'enrichment-lease',
    mosDocumentLock_: fn => fn(), mosDocumentContext_: () => ctx, mosDocumentRead_: () => null,
    mosDocumentSafeCode_: error => error.message,
    mosDocumentParents_: (file, id) => file.parent === id,
    mosDocumentRequire_: (ok, code) => { if (!ok) throw Error(code); },
    PropertiesService: {getScriptProperties: () => p},
    SpreadsheetApp: {
      flush() {},
      openById: id => books.get(id),
      create(name) {
        const id = 'archive-' + (++created), book = new Book(id);
        book.getName = () => name;
        book.setSpreadsheetTimeZone = timeZone => assert.equal(timeZone, db.getSpreadsheetTimeZone());
        books.set(id, book);
        files.set(id, {parent: '', getId: () => id, getName: () => name,
          getMimeType: () => 'application/vnd.google-apps.spreadsheet', isTrashed: () => false,
          moveTo(target) { this.parent = target.getId(); }});
        return book;
      }
    },
    DriveApp: {getFolderById: () => folder, getFileById: id => files.get(id)},
    Utilities: {getUuid: () => String(++uuid), newBlob: value => ({getBytes: () => Buffer.from(value)})},
    marketingFullDigest_: bytes => createHash('sha256').update(bytes).digest('hex'),
    asLiteralCellValue: value => value,
    ensureSheetRowCapacity: (sheet, count) => { if (count > sheet.maxRows) sheet.maxRows = count; },
    console: {log() {}, error() {}}
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../test-console/StorageMaintenance.js'), 'utf8'), context);
  return {log, master, db, ctx, context, p, files, books,
    get pending() { return JSON.parse(p.getProperty('MOS_STORAGE_ARCHIVE_PENDING')); },
    run(mode = 'archive') { return context.mosStorageArchive_(p, ctx, mode, now, this.pending); }};
}

test('preview identifies old error rows without creating an archive or changing either workbook', () => {
  const t = fixture();
  assert.equal(t.run('preview').count, 2);
  assert.equal(t.files.size, 0);
  assert.equal(t.log.getLastRow(), 4);
  assert.equal(t.master.getLastRow(), 2);
});

test('a verified copy releases source rows and links the archive in Contacts', () => {
  const t = fixture();
  const original = t.log.rows.slice(0, 3);
  assert.equal(t.run().count, 2);
  assert.equal(t.log.getMaxRows(), 2);
  assert.equal(t.log.rows[1][2], 'pdf-new');
  assert.equal(t.master.rows[1][0], 'CT-1');
  const archive = t.books.get('archive-1');
  assert.equal(JSON.stringify(archive.getSheets()[0].rows), JSON.stringify(original));
  assert.equal(t.db.getSheetByName('MOS_Storage_Archives').rows[1][1], archive.getUrl());
  assert.equal(t.run().count, 0);
  assert.equal(t.files.size, 1);
});

test('a modified copy leaves every source row intact and resumes without another archive file', () => {
  const t = fixture();
  const originalFlush = t.context.SpreadsheetApp.flush;
  t.context.SpreadsheetApp.flush = () => { t.books.get('archive-1').getSheets()[0].rows[1][3] = 'Changed'; };
  assert.throws(() => t.run(), /ARCHIVE_COPY_VERIFICATION_FAILED/);
  assert.equal(t.log.getLastRow(), 4);
  assert.ok(t.pending);
  t.context.SpreadsheetApp.flush = originalFlush;
  t.books.get('archive-1').getSheets()[0].rows[1][3] = 'First error';
  assert.equal(t.run().count, 2);
  assert.equal(t.files.size, 1);
});

test('a retry after deletion acknowledges the verified copy without deleting newer rows', () => {
  const t = fixture();
  t.context.SpreadsheetApp.flush = () => { if (t.log.getLastRow() === 2) throw Error('interrupted'); };
  assert.throws(() => t.run(), /interrupted/);
  assert.equal(t.log.getLastRow(), 2);
  assert.ok(t.pending);
  t.context.SpreadsheetApp.flush = () => {};
  assert.equal(t.run().count, 2);
  assert.equal(t.log.getLastRow(), 2);
  assert.equal(t.log.rows[1][2], 'pdf-new');
  assert.equal(t.pending, null);
});

test('the daily check defers until pickup is idle and publishes only counts and elapsed time', () => {
  const t = fixture();
  t.p.setProperty('daily', 'daily-id');
  t.p.setProperty('ticket', 'worker-id');
  t.context.mosStorageDaily_('daily-id');
  assert.equal(t.p.getProperty('MOS_STORAGE_STATUS'), null);
  t.p.deleteProperty('ticket');
  t.context.mosStorageRecordBatch_('RESEARCH', 1234);
  t.context.mosStorageDaily_('daily-id');
  const status = JSON.parse(t.p.getProperty('MOS_STORAGE_STATUS'));
  assert.equal(status.contactsCells, 156);
  assert.equal(status.extractionCells, 52);
  assert.equal(status.researchMs, 1234);
  assert.equal(status.extractionMs, null);
  assert.equal(status.archive.mode, 'preview');
  assert.equal(JSON.stringify(status).includes('pdf-'), false);
  assert.equal(t.files.size, 0);
});
