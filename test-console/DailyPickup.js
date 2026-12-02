/** MOS DEV clock handlers. Each pending PDF has a durable entry until its session completes. */
const MOS_PICKUP = {
  daily: 'mosDailyPickup_', batch: 'mosPickupBatch_', clock: 'MOS_PICKUP_DAILY_CLOCK',
  ticket: 'MOS_PICKUP_BATCH_CLOCK', active: 'MOS_PICKUP_ACTIVE', item: 'MOS_PICKUP_PDF_',
  status: 'MOS_PICKUP_STATUS'
};

function mosPickupDeleteTimers_(handler, keepId) {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === handler &&
    t.getUniqueId() !== keepId).forEach(t => ScriptApp.deleteTrigger(t));
}

// Each worker installs its successor before starting work in case Apps Script interrupts it.
function mosPickupSchedule_(minutes) {
  const p = PropertiesService.getScriptProperties();
  let id = '';
  if (minutes) {
    id = ScriptApp.newTrigger(MOS_PICKUP.batch).timeBased().after(minutes * 60000).create().getUniqueId();
    p.setProperty(MOS_PICKUP.ticket, id);
  } else p.deleteProperty(MOS_PICKUP.ticket);
  mosPickupDeleteTimers_(MOS_PICKUP.batch, id);
  return id;
}

function mosGetPickupStatus() {
  const p = PropertiesService.getScriptProperties();
  return {enabled: !!p.getProperty(MOS_PICKUP.clock), message: p.getProperty(MOS_PICKUP.status) || ''};
}

function mosSetDailyPickup(enabled) {
  mosDocumentRequire_(typeof enabled === 'boolean', 'INVALID_SCHEDULE');
  return mosDocumentLock_(() => {
    const p = PropertiesService.getScriptProperties();
    if (enabled) {
      mosDocumentContext_();
      let clock = p.getProperty(MOS_PICKUP.clock);
      if (!clock || !ScriptApp.getProjectTriggers().some(t => t.getUniqueId() === clock)) {
        clock = ScriptApp.newTrigger(MOS_PICKUP.daily).timeBased().atHour(18).nearMinute(0)
          .everyDays(1).inTimezone('America/New_York').create().getUniqueId();
        p.setProperty(MOS_PICKUP.clock, clock);
      }
      mosPickupDeleteTimers_(MOS_PICKUP.daily, clock);
      p.setProperty(MOS_PICKUP.status, 'Waiting for the daily pickup.');
    } else {
      p.deleteProperty(MOS_PICKUP.clock);
      mosPickupSchedule_(0);
      mosPickupDeleteTimers_(MOS_PICKUP.daily);
      p.setProperty(MOS_PICKUP.status, 'A batch already running can finish.');
    }
    return mosGetPickupStatus();
  });
}

function mosRequireManualSetup_() {
  const p = PropertiesService.getScriptProperties();
  mosDocumentRequire_(!(p.getProperty(MOS_PICKUP.clock) && p.getProperty(MOS_PICKUP.active)),
    'DAILY_PICKUP_USING_DOCUMENT_SESSION');
}

function mosRequirePickupItem_(id) {
  const p = PropertiesService.getScriptProperties();
  mosDocumentRequire_(p.getProperty(MOS_PICKUP.clock) && p.getProperty(MOS_PICKUP.active) === id &&
    p.getProperty(MOS_PICKUP.item + id), 'PICKUP_STOPPED');
}

function mosDailyPickup_(event) {
  return mosDocumentLock_(() => {
    const p = PropertiesService.getScriptProperties();
    if (!event || String(event.triggerUid) !== p.getProperty(MOS_PICKUP.clock)) return;
    // A partially completed sheet switch can be recovered by its existing worker.
    if (p.getProperty('MOS_DOCUMENT_SWITCH') && p.getProperty(MOS_PICKUP.active)) {
      mosPickupSchedule_(1);
      return;
    }
    const ctx = mosDocumentContext_(), run = mosDocumentRead_();
    const files = ctx.input.getFilesByType('application/pdf');
    const existing = p.getProperties();
    const additions = {};
    while (files.hasNext()) {
      const file = files.next(), id = file.getId(), key = MOS_PICKUP.item + id;
      if (file.isTrashed() || existing[key] || run?.documentId === id) continue;
      additions[key] = JSON.stringify({id, at: Date.now(), requestId: Utilities.getUuid()});
    }
    if (Object.keys(additions).length) p.setProperties(additions, false);
    if (Object.keys(additions).length || Object.keys(existing).some(k => k.startsWith(MOS_PICKUP.item))) {
      if (!p.getProperty(MOS_PICKUP.ticket)) mosPickupSchedule_(1);
      p.setProperty(MOS_PICKUP.status, 'Reports queued for background processing.');
    } else p.setProperty(MOS_PICKUP.status, 'No new PDFs at the last pickup.');
  });
}

function mosPickupNext_(p) {
  const active = p.getProperty(MOS_PICKUP.active);
  if (active && p.getProperty(MOS_PICKUP.item + active)) return JSON.parse(p.getProperty(MOS_PICKUP.item + active));
  const entries = Object.entries(p.getProperties()).filter(([key]) => key.startsWith(MOS_PICKUP.item))
    .map(([,value]) => JSON.parse(value)).sort((a,b) => a.at - b.at || a.id.localeCompare(b.id));
  if (entries.length) p.setProperty(MOS_PICKUP.active, entries[0].id);
  else p.deleteProperty(MOS_PICKUP.active);
  return entries[0];
}

function mosPickupFinish_(p, id) {
  p.deleteProperty(MOS_PICKUP.item + id);
  p.deleteProperty(MOS_PICKUP.active);
}

// Save the new workbook ID before moving it. An interrupted move reuses the same book.
function mosPickupBook_(p, job, role, oldId) {
  const parent = DriveApp.getFileById(oldId).getParents().next();
  if (!job[role]) {
    const book = SpreadsheetApp.create('MOS DEV ' + role + ' ' + job.id);
    job[role] = book.getId();
    p.setProperty(MOS_PICKUP.item + job.id, JSON.stringify(job));
  }
  const file = DriveApp.getFileById(job[role]);
  if (!mosDocumentParents_(file, parent.getId())) file.moveTo(parent);
  return job[role];
}

function mosPickupStep_(p, job) {
  const pending = JSON.parse(p.getProperty('MOS_DOCUMENT_SWITCH') || 'null');
  if (pending) {
    mosDocumentRequire_(pending.requestId === job.requestId, 'FINISH_PENDING_DOCUMENT_SETUP_FIRST');
  }
  const run = pending ? null : mosDocumentRead_();
  if (run && run.documentId === job.id && run.state === 'COMPLETE') {
    mosDocumentLock_(() => mosPickupFinish_(p, job.id));
    return 'Report complete.';
  }
  if (run && run.state !== 'COMPLETE') {
    if (!run.scheduled || run.documentId !== job.id || run.state === 'PAUSED') {
      throw Error('FINISH_OR_RESUME_CURRENT_DOCUMENT');
    }
    const result = mosAdvanceDocument_(run.runId, job.id);
    mosDocumentRequire_(result.ready, result.code || 'DOCUMENT_STEP_FAILED');
    mosDocumentRequire_(result.run.state !== 'PAUSED', result.run.code || 'DOCUMENT_PAUSED');
    return 'Processing ' + result.run.documentName;
  }
  if (!pending) {
    mosDocumentContext_();
    const file = DriveApp.getFileById(job.id);
    if (file.isTrashed() || !mosDocumentParents_(file, p.getProperty('PARSER_INPUT_FOLDER'))) {
      mosDocumentLock_(() => mosPickupFinish_(p, job.id));
      return 'Skipped a PDF removed from Input.';
    }
  }
  if (pending || run) {
    if (!pending) mosDocumentLock_(() => {
      mosRequirePickupItem_(job.id);
      mosPickupBook_(p, job, 'Extraction', p.getProperty('SPREADSHEET_DATA_EXTRACTION'));
      mosPickupBook_(p, job, 'Contacts', p.getProperty('CONTACT_DATABASE_SPREADSHEET_ID'));
    });
    const result = mosPrepareDocument_(job.Extraction, job.Contacts, job.requestId, 'PREPARE_NEW_RUN', job.id);
    mosDocumentRequire_(result.ok, result.code || 'DOCUMENT_SETUP_FAILED');
    // The Marketing runtime reads spreadsheet IDs when each invocation starts.
    return 'Fresh report spreadsheets prepared.';
  }
  const result = mosStartDocument_(job.id);
  mosDocumentRequire_(result.ready && result.run, result.code || 'DOCUMENT_START_FAILED');
  return 'Started ' + result.run.documentName;
}

function mosPickupBatch_(event) {
  const p = PropertiesService.getScriptProperties();
  const work = mosDocumentLock_(() => {
    if (!event || !p.getProperty(MOS_PICKUP.clock) || String(event.triggerUid) !== p.getProperty(MOS_PICKUP.ticket)) return;
    const job = mosPickupNext_(p);
    if (!job) {
      mosPickupSchedule_(0);
      p.setProperty(MOS_PICKUP.status, 'Pickup queue complete.');
      return;
    }
    return {job, recovery: mosPickupSchedule_(8)};
  });
  if (!work) return;
  let delay = 1, message;
  try { message = mosPickupStep_(p, work.job); }
  catch (error) {
    delay = 0;
    message = 'Pickup paused: ' + mosDocumentSafeCode_(error) + '. Check the document run and execution log.';
    console.error(mosRedact_(String(error)));
  } finally {
    mosDocumentLock_(() => {
      if (work.recovery !== p.getProperty(MOS_PICKUP.ticket)) return;
      p.setProperty(MOS_PICKUP.status, message || 'Processing interrupted.');
      mosPickupSchedule_(p.getProperty(MOS_PICKUP.clock) ? delay : 0);
    });
  }
}
