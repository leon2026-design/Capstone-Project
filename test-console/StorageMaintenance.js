/** Monthly maintenance for the DEV error log. Contact identities and processing history are live data. */
const MOS_STORAGE = {
  mode: 'MOS_STORAGE_ARCHIVE_MODE', status: 'MOS_STORAGE_STATUS', batchPrefix: 'MOS_STORAGE_BATCH_MS_',
  pending: 'MOS_STORAGE_ARCHIVE_PENDING', destination: 'MOS_STORAGE_ARCHIVE_BOOK',
  lastCheck: 'MOS_STORAGE_ARCHIVE_CHECKED', period: 30 * 86400000, chunk: 250,
  source: 'Marketing_Run_Log'
};

function mosStorageGridCells_(book) {
  return book.getSheets().reduce((cells, sheet) => cells + sheet.getMaxRows() * sheet.getMaxColumns(), 0);
}

function mosStorageRecordBatch_(phase, elapsed) {
  try {
    PropertiesService.getScriptProperties().setProperty(MOS_STORAGE.batchPrefix + phase, String(elapsed));
  } catch (error) {
    console.error('MOS storage timing: ' + mosDocumentSafeCode_(error));
  }
}

function mosStorageDaily_(triggerId) {
  try {
    mosDocumentLock_(() => {
      const p = PropertiesService.getScriptProperties();
      if (!triggerId || triggerId !== p.getProperty(MOS_PICKUP.clock) ||
          p.getProperty(MOS_PICKUP.ticket) || p.getProperty('MOS_DOCUMENT_SWITCH')) return;
      const ctx = mosDocumentContext_();
      const status = {
        contactsCells: mosStorageGridCells_(ctx.db), extractionCells: mosStorageGridCells_(ctx.source),
        extractionMs: Number(p.getProperty(MOS_STORAGE.batchPrefix + 'EXTRACTION')) || null,
        researchMs: Number(p.getProperty(MOS_STORAGE.batchPrefix + 'RESEARCH')) || null
      };
      const now = Date.now(), mode = p.getProperty(MOS_STORAGE.mode) === 'archive' ? 'archive' : 'preview';
      const completed = p.getProperty(MOS_STORAGE.lastCheck)?.split(':');
      const pending = JSON.parse(p.getProperty(MOS_STORAGE.pending) || 'null');
      if (pending || completed?.[0] !== mode || now - Number(completed[1]) >= MOS_STORAGE.period) {
        const run = mosDocumentRead_();
        if ((!run || (mosDocumentTerminal_(run) && !(run.lease?.expiresAt > now))) &&
            ![MARKETING_RUN_LEASE, DJ_ENRICHMENT_LIVE_LEASE].some(key =>
              JSON.parse(p.getProperty(key) || 'null')?.expiresAt > now)) {
          status.archive = mosStorageArchive_(p, ctx, mode, now, pending);
          // Continue a full chunk on the next daily tick until the old prefix is drained.
          if (status.archive.count < MOS_STORAGE.chunk && !status.archive.pending) {
            p.setProperty(MOS_STORAGE.lastCheck, mode + ':' + now);
          }
        }
      }
      const previous = JSON.parse(p.getProperty(MOS_STORAGE.status) || 'null');
      if (!status.archive && previous?.archive) status.archive = previous.archive;
      p.setProperty(MOS_STORAGE.status, JSON.stringify(status));
      console.log('MOS storage: ' + JSON.stringify(status));
    });
  } catch (error) {
    console.error('MOS storage check: ' + mosDocumentSafeCode_(error));
    try {
      const p = PropertiesService.getScriptProperties();
      const previous = JSON.parse(p.getProperty(MOS_STORAGE.status) || '{}');
      p.setProperty(MOS_STORAGE.status, JSON.stringify({...previous, needsAttention: true}));
    } catch (_) {}
  }
}

function mosStorageArchive_(p, ctx, mode, now, pending) {
  const source = ctx.db.getSheetByName(MOS_STORAGE.source);
  if (!source && !pending) return {mode, count: 0};
  const cols = MARKETING_ERROR_HEADERS.length;
  mosDocumentRequire_(source && source.getLastColumn() === cols &&
    JSON.stringify(source.getRange(1, 1, 1, cols).getValues()[0]) === JSON.stringify(MARKETING_ERROR_HEADERS),
  'ARCHIVE_SOURCE_SCHEMA_CHANGED');
  if (mode !== 'archive' && pending) return {mode, count: pending.count, pending: true};

  const readRows = (first, max) => {
    const count = Math.min(max, source.getLastRow() - first + 1);
    return count > 0 ? source.getRange(first, 1, count, cols).getValues() : [];
  };
  const digest = rows => marketingFullDigest_(Utilities.newBlob(JSON.stringify(rows)).getBytes());
  if (!pending) {
    const cutoff = now - MOS_STORAGE.period;
    const rows = readRows(2, MOS_STORAGE.chunk);
    const stop = rows.findIndex(row => typeof row[0]?.getTime !== 'function' || !(row[0].getTime() < cutoff));
    const eligible = stop < 0 ? rows : rows.slice(0, stop);
    if (mode !== 'archive' || !eligible.length) return {mode, count: eligible.length};
    const month = new Date(now).toISOString().slice(0, 7);
    const destination = mosStorageArchiveBook_(p, ctx, month);
    const after = readRows(2 + eligible.length, MOS_STORAGE.chunk);
    pending = {
      sourceId: ctx.db.getId(), sheetId: source.getSheetId(), archiveId: destination.getId(),
      tab: 'Log ' + Utilities.getUuid(), count: eligible.length, before: digest(eligible),
      after: digest(after), afterCount: after.length, gridRows: source.getMaxRows()
    };
    p.setProperty(MOS_STORAGE.pending, JSON.stringify(pending));
  }

  mosDocumentRequire_(pending.sourceId === ctx.db.getId() && pending.sheetId === source.getSheetId(),
    'ARCHIVE_SOURCE_BINDING_CHANGED');
  const destination = mosStorageOpenArchive_(ctx, pending.archiveId);
  let tab = destination.getSheetByName(pending.tab);
  const expectedContents = () => tab && tab.getLastRow() === pending.count + 1 && tab.getLastColumn() === cols &&
    !tab.getRange(1, 1, pending.count + 1, cols).getFormulas().some(row => row.some(Boolean)) &&
    JSON.stringify(tab.getRange(1, 1, 1, cols).getValues()[0]) === JSON.stringify(MARKETING_ERROR_HEADERS) &&
    digest(tab.getRange(2, 1, pending.count, cols).getValues()) === pending.before;
  const rows = readRows(2, pending.count);
  if (source.getMaxRows() === pending.gridRows && digest(rows) === pending.before) {
    const range = source.getRange(2, 1, pending.count, cols);
    mosDocumentRequire_(!range.getFormulas().some(row => row.some(Boolean)) &&
      !range.getNotes().some(row => row.some(Boolean)), 'ARCHIVE_SOURCE_HAS_FORMULAS_OR_NOTES');
    if (!tab) tab = destination.insertSheet(pending.tab);
    if (!tab.getLastRow()) {
      ensureSheetRowCapacity(tab, pending.count + 1);
      tab.getRange(1, 1, pending.count + 1, cols)
        .setValues([MARKETING_ERROR_HEADERS, ...rows].map(row => row.map(asLiteralCellValue)));
      SpreadsheetApp.flush();
    }
    mosDocumentRequire_(expectedContents(), 'ARCHIVE_COPY_VERIFICATION_FAILED');
    // Verify source again immediately before deleting the archived prefix.
    mosDocumentRequire_(source.getMaxRows() === pending.gridRows && digest(readRows(2, pending.count)) === pending.before,
      'ARCHIVE_SOURCE_CHANGED');
    source.deleteRows(2, pending.count);
    SpreadsheetApp.flush();
  }
  // Also recognizes a completed deletion if an execution stopped before acknowledging it.
  mosDocumentRequire_(source.getMaxRows() === pending.gridRows - pending.count &&
    digest(readRows(2, pending.afterCount)) === pending.after && expectedContents(), 'ARCHIVE_SOURCE_CHANGED');
  mosStorageLinkArchive_(ctx.db, destination);
  p.deleteProperty(MOS_STORAGE.pending);
  return {mode, count: pending.count};
}

function mosStorageOpenArchive_(ctx, id) {
  const file = DriveApp.getFileById(id);
  mosDocumentRequire_(id !== ctx.db.getId() && id !== ctx.source.getId() && !file.isTrashed() &&
    file.getName().startsWith('MOS DEV Storage Archive ') &&
    file.getMimeType() === 'application/vnd.google-apps.spreadsheet' &&
    mosDocumentParents_(file, ctx.p.MOS_SHARED_PROJECT_FOLDER_ID), 'ARCHIVE_DESTINATION_INVALID');
  return SpreadsheetApp.openById(id);
}

function mosStorageArchiveBook_(p, ctx, month) {
  const bound = JSON.parse(p.getProperty(MOS_STORAGE.destination) || 'null');
  if (bound?.month === month && bound.sourceId === ctx.db.getId()) return mosStorageOpenArchive_(ctx, bound.id);
  const binding = marketingFullDigest_(Utilities.newBlob(ctx.db.getId()).getBytes()).slice(0, 12);
  const title = 'MOS DEV Storage Archive ' + month + ' (' + binding + ')';
  const folder = DriveApp.getFolderById(ctx.p.MOS_SHARED_PROJECT_FOLDER_ID);
  mosDocumentRequire_(!folder.isTrashed(), 'ARCHIVE_FOLDER_INVALID');
  const files = folder.getFilesByName(title);
  const id = files.hasNext() ? files.next().getId() : null;
  mosDocumentRequire_(!files.hasNext(), 'ARCHIVE_DESTINATION_AMBIGUOUS');
  let book;
  if (id) book = mosStorageOpenArchive_(ctx, id);
  else {
    book = SpreadsheetApp.create(title);
    book.setSpreadsheetTimeZone(ctx.db.getSpreadsheetTimeZone());
    DriveApp.getFileById(book.getId()).moveTo(folder);
    book = mosStorageOpenArchive_(ctx, book.getId());
  }
  p.setProperty(MOS_STORAGE.destination, JSON.stringify({month, sourceId: ctx.db.getId(), id: book.getId()}));
  return book;
}

function mosStorageLinkArchive_(db, archive) {
  const sheet = db.getSheetByName('MOS_Storage_Archives') || db.insertSheet('MOS_Storage_Archives');
  const headers = ['Archive workbook', 'URL'];
  if (!sheet.getLastRow()) sheet.appendRow(headers);
  const entries = sheet.getRange(1, 1, sheet.getLastRow(), headers.length).getValues();
  mosDocumentRequire_(JSON.stringify(entries[0]) === JSON.stringify(headers), 'ARCHIVE_INDEX_SCHEMA_CHANGED');
  if (entries.slice(1).some(row => row[1] === archive.getUrl())) return;
  ensureSheetRowCapacity(sheet, sheet.getLastRow() + 1);
  sheet.appendRow([archive.getName(), archive.getUrl()]);
}

// Owner-run DEV smoke. All source rows and the maintenance journal belong to this exercise.
function mosExerciseArchiveRecovery_() {
  const approved = mosDocumentContext_();
  const folder = DriveApp.getFolderById(approved.p.MOS_SHARED_PROJECT_FOLDER_ID);
  const db = SpreadsheetApp.create('MOS DEV Disposable archive exercise ' + Utilities.getUuid());
  DriveApp.getFileById(db.getId()).moveTo(folder);
  const sheet = db.getSheets()[0].setName(MOS_STORAGE.source);
  const now = Date.now();
  sheet.getRange(1, 1, 3, 4).setValues([MARKETING_ERROR_HEADERS,
    [new Date(now - 40 * 86400000), 'TEST', 'fictional-old', 'Example error'],
    [new Date(now), 'TEST', 'fictional-recent', 'Example error']]);
  SpreadsheetApp.flush();
  const values = new Map();
  let interrupt = true;
  const journal = {getProperty: key => values.get(key) || null, setProperty: (key, value) => values.set(key, value),
    deleteProperty(key) {
      if (interrupt && key === MOS_STORAGE.pending) { interrupt = false; throw Error('TEST_INTERRUPTION'); }
      values.delete(key);
    }};
  const ctx = {p: approved.p, db, source: approved.source};
  try { mosStorageArchive_(journal, ctx, 'archive', now, null); }
  catch (e) { if (e.message !== 'TEST_INTERRUPTION') throw e; }
  mosDocumentRequire_(!interrupt, 'ARCHIVE_SMOKE_INTERRUPTION_MISSING');
  mosStorageArchive_(journal, ctx, 'archive', now, JSON.parse(journal.getProperty(MOS_STORAGE.pending)));
  mosDocumentRequire_(sheet.getLastRow() === 2 && sheet.getRange(2, 3).getValue() === 'fictional-recent' &&
    db.getSheetByName('MOS_Storage_Archives').getLastRow() === 2 && !journal.getProperty(MOS_STORAGE.pending),
    'ARCHIVE_SMOKE_RECOVERY_FAILED');
  console.log('Archive recovery passed. Disposable workbook: ' + db.getUrl());
  return 'ARCHIVE_RECOVERY_PASSED';
}
