/** MOS DEV clock handlers. Each pending report has a durable entry until its session completes. */
const MOS_PICKUP = {
  daily: 'mosDailyPickup_', batch: 'mosPickupBatch_', clock: 'MOS_PICKUP_DAILY_CLOCK',
  scan: 'mosScanPickup_', scanner: 'MOS_PICKUP_SCAN_CLOCK',
  due: 'MOS_PICKUP_BATCH_DUE', missed: 'MOS_PICKUP_MISSED_CLOCK',
  ticket: 'MOS_PICKUP_BATCH_CLOCK', active: 'MOS_PICKUP_ACTIVE', item: 'MOS_PICKUP_PDF_',
  status: 'MOS_PICKUP_STATUS', lastResult: 'MOS_PICKUP_LAST_RESULT'
};
const MOS_PICKUP_UPLOAD_MAX = 10 * 1024 * 1024;
const MOS_REPORT_MIME = {
  pdf: 'application/pdf',
  csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
};

function mosPickupSupportsFile_(file) {
  const mime = file.getMimeType();
  if (mime === MOS_REPORT_MIME.pdf) return true;
  const extension = /\.(csv|docx)$/i.exec(file.getName())?.[1].toLowerCase();
  return !!extension && MOS_REPORT_MIME[extension] === mime;
}

function mosPickupEntry_(file) {
  return {id: file.getId(), at: Date.now(), created: file.getDateCreated().getTime(), requestId: Utilities.getUuid()};
}

function mosUploadPickupReport(report) {
  let stage = 'VALIDATION';
  try {
    const email = Session.getActiveUser().getEmail();
    mosDocumentRequire_(email, 'REPORT_UPLOAD_ACCESS_REQUIRED');
    mosDocumentRequire_(report && typeof report.name === 'string' && typeof report.base64 === 'string', 'SELECT_ONE_REPORT');
    const name = report.name.split(/[\\/]/).pop().trim();
    const extension = /\.(pdf|csv|docx)$/i.exec(name)?.[1].toLowerCase();
    mosDocumentRequire_(name.length <= 200 && extension && !/[\x00-\x1f\x7f]/.test(name), 'SELECT_ONE_REPORT');
    const mime = MOS_REPORT_MIME[extension];
    mosDocumentRequire_(report.base64.length <= Math.ceil(MOS_PICKUP_UPLOAD_MAX / 3) * 4, 'REPORT_UPLOAD_TOO_LARGE');
    mosDocumentRequire_(/^([A-Za-z0-9+/]+)={0,2}$/.test(report.base64) && report.base64.length % 4 === 0, 'INVALID_REPORT_UPLOAD');
    const bytes = Utilities.base64Decode(report.base64);
    mosDocumentRequire_(bytes.length <= MOS_PICKUP_UPLOAD_MAX, 'REPORT_UPLOAD_TOO_LARGE');
    if (extension === 'pdf') mosDocumentRequire_(String.fromCharCode(...bytes.slice(0, 5)) === '%PDF-', 'INVALID_PDF');
    if (extension === 'docx') mosDocumentRequire_(String.fromCharCode(...bytes.slice(0, 4)) === 'PK\x03\x04', 'INVALID_DOCX');
    const blob = Utilities.newBlob(bytes, mime, name);
    if (extension === 'csv') marketingReadCampaignCsv_(blob.getDataAsString('UTF-8'));
    const digest = marketingFullDigest_(bytes);
    return mosDocumentLock_(() => {
      stage = 'CONFIGURATION';
      const ctx = mosDocumentContext_();
      const access = String(ctx.input.getAccess(email));
      mosDocumentRequire_(['OWNER', 'EDIT', 'ORGANIZER', 'FILE_ORGANIZER'].includes(access), 'REPORT_UPLOAD_ACCESS_REQUIRED');
      stage = 'DUPLICATE_CHECK';
      const p = PropertiesService.getScriptProperties();
      const files = ctx.input.getFilesByType(mime);
      let matchingFile;
      while (files.hasNext()) {
        const file = files.next();
        if (!file.isTrashed() && file.getSize() === bytes.length &&
            marketingFullDigest_(file.getBlob().getBytes()) === digest) {
          matchingFile = file;
          const id = file.getId();
          if (p.getProperty(MOS_PICKUP.item + id) || p.getProperty(MOS_DOCUMENT_CANCELLED_FILE + id) ||
              mosDocumentRead_()?.documentId === id) {
            return {ok: true, duplicate: true, pickup: mosGetPickupStatus()};
          }
        }
      }
      if (marketingContentOriginal_(digest.slice(0, 16), '', digest)) {
        return {ok: true, duplicate: true, pickup: mosGetPickupStatus()};
      }
      // Reuse an identical file already in Input, including a prior upload whose queue write failed.
      stage = 'SAVE_TO_DRIVE';
      const file = matchingFile || ctx.input.createFile(blob);
      stage = 'REGISTER_QUEUE';
      p.setProperty(MOS_PICKUP.item + file.getId(), JSON.stringify(mosPickupEntry_(file)));
      return {ok: true, duplicate: false, pickup: mosGetPickupStatus()};
    });
  } catch (error) {
    const code = mosDocumentSafeCode_(error);
    console.warn('Report upload ' + stage + ' ' + code);
    return {ok: false, code, stage};
  }
}

function mosPickupDeleteTimers_(handler, keepId, triggers = ScriptApp.getProjectTriggers()) {
  triggers.filter(t => t.getHandlerFunction() === handler &&
    t.getUniqueId() !== keepId).forEach(t => ScriptApp.deleteTrigger(t));
}

// Each worker installs its successor before starting work in case Apps Script interrupts it.
function mosPickupSchedule_(minutes) {
  const p = PropertiesService.getScriptProperties();
  let id = '';
  if (minutes) {
    id = ScriptApp.newTrigger(MOS_PICKUP.batch).timeBased().after(minutes * 60000).create().getUniqueId();
    p.setProperties({[MOS_PICKUP.ticket]: id, [MOS_PICKUP.due]: String(Date.now() + minutes * 60000)}, false);
  } else {
    p.deleteProperty(MOS_PICKUP.ticket);
    p.deleteProperty(MOS_PICKUP.due);
  }
  p.deleteProperty(MOS_PICKUP.missed);
  const triggers = ScriptApp.getProjectTriggers();
  mosPickupDeleteTimers_(MOS_PICKUP.batch, id, triggers);
  // The worker keeps its own cadence. Only a live queue needs a folder watcher.
  if (minutes) mosPickupEnsureScanner_(p, triggers);
  else mosPickupStopScanner_(p, triggers);
  return id;
}

function mosGetPickupStatus() {
  const p = PropertiesService.getScriptProperties();
  const active = p.getProperty(MOS_PICKUP.active);
  const entries = mosPickupEntries_(p.getProperties());
  const status = (p.getProperty(MOS_PICKUP.status) || '').replace(/^(Started|Processing) [\s\S]*/, '$1 a report.');
  const lastResult = (p.getProperty(MOS_PICKUP.lastResult) || '').replace(/^[\s\S]*: (Report complete\.|Duplicate report skipped\.)$/, '$1');
  const result = {enabled: !!p.getProperty(MOS_PICKUP.clock), lastResult,
    message: active && mosPickupOverdue_(p) ? 'Waiting for the next recovery check.' : status,
    queuedCount: entries.filter(entry => !entry.attention && entry.id !== active).length};
  const held = entries.filter(entry => entry.attention);
  if (held.length) result.attention = {count: held.length, token: held[0].requestId, code: held[0].attention};
  const storage = p.getProperty('MOS_STORAGE_STATUS');
  if (storage) result.storage = JSON.parse(storage);
  return result;
}

function mosSetDailyPickup(enabled) {
  mosDocumentRequire_(typeof enabled === 'boolean', 'INVALID_SCHEDULE');
  return mosDocumentLock_(() => {
    const p = PropertiesService.getScriptProperties();
    if (enabled) {
      mosDocumentContext_();
      let clock = p.getProperty(MOS_PICKUP.clock);
      if (!clock || !ScriptApp.getProjectTriggers().some(t => t.getUniqueId() === clock)) {
        clock = ScriptApp.newTrigger(MOS_PICKUP.daily).timeBased().atHour(16).nearMinute(0)
          .everyDays(1).inTimezone('America/New_York').create().getUniqueId();
        p.setProperty(MOS_PICKUP.clock, clock);
      }
      mosPickupDeleteTimers_(MOS_PICKUP.daily, clock);
      if (!p.getProperty(MOS_PICKUP.ticket)) {
        mosPickupStopScanner_(p);
        p.setProperty(MOS_PICKUP.status, 'Waiting for the daily pickup.');
      }
    } else {
      p.deleteProperty(MOS_PICKUP.clock);
      mosPickupSchedule_(0);
      mosPickupDeleteTimers_(MOS_PICKUP.daily);
      p.setProperty(MOS_PICKUP.status, 'A batch already running can finish.');
    }
    return mosGetPickupStatus();
  });
}

function mosPickupStopScanner_(p, triggers) {
  mosPickupDeleteTimers_(MOS_PICKUP.scan, undefined, triggers);
  p.deleteProperty(MOS_PICKUP.scanner);
}

function mosPickupHasWork_(p) {
  return mosPickupEntries_(p.getProperties()).some(entry => !entry.attention);
}

function mosPickupEnsureScanner_(p, triggers = ScriptApp.getProjectTriggers()) {
  let id = p.getProperty(MOS_PICKUP.scanner);
  if (!id || !triggers.some(t => t.getUniqueId() === id && t.getHandlerFunction() === MOS_PICKUP.scan)) {
    id = ScriptApp.newTrigger(MOS_PICKUP.scan).timeBased().everyMinutes(5).create().getUniqueId();
    p.setProperty(MOS_PICKUP.scanner, id);
  }
  mosPickupDeleteTimers_(MOS_PICKUP.scan, id, triggers);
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
  const scanned = mosDocumentLock_(() => {
    const p = PropertiesService.getScriptProperties();
    if (!event || String(event.triggerUid) !== p.getProperty(MOS_PICKUP.clock)) return;
    // A partially completed sheet switch can be recovered by its existing worker.
    if (p.getProperty('MOS_DOCUMENT_SWITCH') && p.getProperty(MOS_PICKUP.active)) {
      mosPickupSchedule_(1);
      return;
    }
    const run = mosDocumentRead_();
    mosPickupScanInput_(p, mosDocumentContext_(), run);
    if (run?.state === 'PAUSED') {
      mosPickupStopScanner_(p);
      return true;
    }
    if (mosPickupHasWork_(p)) {
      if (!mosPickupHasTicket_(p)) mosPickupSchedule_(1);
      else mosPickupEnsureScanner_(p);
      p.setProperty(MOS_PICKUP.status, 'Reports queued for background processing.');
    } else {
      mosPickupStopScanner_(p);
      p.setProperty(MOS_PICKUP.status, 'No new reports at the last pickup.');
    }
    return true;
  });
  if (scanned && typeof mosStorageDaily_ === 'function') mosStorageDaily_(String(event.triggerUid));
}

// Old installations can still have an all-day scanner. Retire it before opening Drive.
function mosScanPickup_(event) {
  // This clock repeats. Skip contention instead of competing with a sheet write.
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const p = PropertiesService.getScriptProperties();
    if (!event || String(event.triggerUid) !== p.getProperty(MOS_PICKUP.scanner)) return;
    if (!p.getProperty(MOS_PICKUP.clock) || !mosPickupHasWork_(p)) {
      return mosPickupStopScanner_(p);
    }
    if (p.getProperty('MOS_DOCUMENT_SWITCH')) return;
    const run = mosDocumentRead_();
    if (run?.state === 'PAUSED') return mosPickupStopScanner_(p);
    // Repair first, so even a slow folder read cannot strand the worker.
    const legacyExpired = run?.scheduled && run.lease?.expiresAt <= Date.now() && !p.getProperty(MOS_PICKUP.due);
    if (legacyExpired || !mosPickupHasTicket_(p)) mosPickupSchedule_(1);
    mosPickupScanInput_(p, mosDocumentContext_(), run);
  } finally { lock.releaseLock(); }
}

function mosPickupScanInput_(p, ctx, run) {
  const files = ctx.input.getFiles();
  const existing = p.getProperties(), additions = {}, present = new Set();
  const at = Date.now();
  while (files.hasNext()) {
    const file = files.next(), id = file.getId(), key = MOS_PICKUP.item + id;
    if (file.isTrashed() || !mosPickupSupportsFile_(file)) continue;
    present.add(id);
    if (existing[key] || existing[MOS_DOCUMENT_CANCELLED_FILE + id] ||
        (run?.documentId === id && run.state !== 'COMPLETE')) continue;
    // Use creation time to order uploads first seen on the same scan. Moves into this
    // folder between scans do not expose an exact arrival time through DriveApp.
    additions[key] = JSON.stringify({...mosPickupEntry_(file), at});
  }
  if (Object.keys(additions).length) p.setProperties(additions, false);
  const active = existing[MOS_PICKUP.active];
  let removed = 0;
  for (const entry of mosPickupEntries_(existing)) {
    if (!entry.attention && !entry.checkpoint && entry.id !== active && entry.id !== run?.documentId && !present.has(entry.id)) {
      p.deleteProperty(MOS_PICKUP.item + entry.id);
      removed++;
    }
  }
  if (removed) p.setProperty(MOS_PICKUP.lastResult, 'Removed ' + removed + ' waiting report(s) no longer in Input.');
}

function mosPickupEntries_(properties) {
  return Object.entries(properties).filter(([key]) => key.startsWith(MOS_PICKUP.item))
    .map(([,value]) => JSON.parse(value))
    .sort((a,b) => a.at - b.at || (a.created || a.at) - (b.created || b.at) || a.id.localeCompare(b.id));
}

// A fired one-shot can still appear in getProjectTriggers(). The UID fences
// late deliveries and failed lock attempts from superseding a newer timer.
function mosPickupOverdue_(p) {
  const id = p.getProperty(MOS_PICKUP.ticket);
  const due = Number(p.getProperty(MOS_PICKUP.due));
  return !!id && (p.getProperty(MOS_PICKUP.missed) === id || (due > 0 && Date.now() > due + 120000));
}

function mosPickupHasTicket_(p) {
  const id = p.getProperty(MOS_PICKUP.ticket);
  return !!id && !mosPickupOverdue_(p) && ScriptApp.getProjectTriggers().some(t => t.getUniqueId() === id && t.getHandlerFunction() === MOS_PICKUP.batch);
}

function mosPickupNext_(p) {
  const active = p.getProperty(MOS_PICKUP.active);
  if (active && p.getProperty(MOS_PICKUP.item + active)) return JSON.parse(p.getProperty(MOS_PICKUP.item + active));
  const entries = mosPickupEntries_(p.getProperties()).filter(entry => !entry.attention);
  if (entries.length) p.setProperty(MOS_PICKUP.active, entries[0].id);
  else p.deleteProperty(MOS_PICKUP.active);
  return entries[0];
}

function mosPickupFinish_(p, id, message) {
  p.deleteProperty(MOS_PICKUP.item + id);
  if (p.getProperty(MOS_PICKUP.active) === id) p.deleteProperty(MOS_PICKUP.active);
  p.setProperty(MOS_PICKUP.lastResult, message);
}

function mosPickupStep_(p, job) {
  if (job.checkpoint && !job.attention) {
    mosDocumentLock_(() => {
      mosRequirePickupItem_(job.id);
      const current = mosDocumentRead_();
      mosDocumentRequire_(!current || mosDocumentTerminal_(current) && !(current.lease?.expiresAt > Date.now()) || current.runId === job.checkpoint.runId,
        'FINISH_OR_RESUME_CURRENT_DOCUMENT');
      if (current?.runId !== job.checkpoint.runId) {
        mosDocumentSave_(mosDocumentTerminal_(job.checkpoint) ? job.checkpoint :
          Object.assign({}, job.checkpoint, {state:'RUNNING', code:'', lease:null, stalled:0}));
      }
      delete job.checkpoint;
      p.setProperty(MOS_PICKUP.item + job.id, JSON.stringify(job));
    });
  }
  const pending = JSON.parse(p.getProperty('MOS_DOCUMENT_SWITCH') || 'null');
  if (pending) {
    mosDocumentRequire_(pending.requestId === job.requestId, 'FINISH_PENDING_DOCUMENT_SETUP_FIRST');

    // Finish an already journaled switch from the previous release once.
    const result = mosPrepareDocument_(job.Extraction, job.Contacts, job.requestId, 'PREPARE_NEW_RUN', job.id);
    mosDocumentRequire_(result.ok, result.code || 'DOCUMENT_SETUP_FAILED');
    return 'Recovered the previous document setup.';
  }
  const run = mosDocumentRead_();
  if (mosDocumentWasCancelled_(job.id)) {
    if (run?.documentId === job.id && run.lease?.expiresAt > Date.now()) {
      return 'Cancelling a report. An active batch is finishing.';
    }
    mosDocumentLock_(() => mosPickupFinish_(p, job.id, 'Report cancelled.'));
    return 'Report cancelled.';
  }
  if (run?.state === 'CANCELLED' && run.lease?.expiresAt > Date.now()) {
    return 'Cancelling a report. An active batch is finishing.';
  }
  if (run && run.documentId === job.id && run.state === 'COMPLETE') {
    // A completed report can be put back in Input. Archive it again without research.
    const ctx = mosDocumentContext_();
    const file = mosPickupFindInInput_(ctx.input, job.id);
    if (file) {
      marketingCheckReportDigest_(marketingFullDigest_(file.getBlob().getBytes()), run.digest);
      file.moveTo(ctx.output);
    }
    const message = run.code === 'DUPLICATE_REPORT_SKIPPED' || file ? 'Duplicate report skipped.' : 'Report complete.';
    mosDocumentLock_(() => mosPickupFinish_(p, job.id, message));
    return message;
  }
  if (run && !mosDocumentTerminal_(run)) {
    if (!run.scheduled || run.documentId !== job.id || run.state === 'PAUSED') {
      throw Error('FINISH_OR_RESUME_CURRENT_DOCUMENT');
    }
    // An imported report is expected in Processed even if the last extraction
    // invocation did not yet persist the transition to the research phase.
    if (run.phase === 'EXTRACTION' && !run.lease &&
        !mosPickupFindInInput_(mosDocumentContext_().input, job.id)) {
      const checkpoint = JSON.parse(p.getProperty('MA_REPORT_' + job.id) || 'null');
      if (checkpoint?.state !== 'IMPORTED') {
        const stopped = mosDocumentLock_(() => {
          const current = mosDocumentRead_();
          if (current?.runId === run.runId && current.state === 'CANCELLED') return 'cancelled';
          mosDocumentRequire_(current?.runId === run.runId && current.state === 'RUNNING' && !current.lease,
            'DOCUMENT_RUN_MISMATCH');
          if (p.getProperty('MA_JOB_' + job.id) || p.getProperty('MA_REPORT_' + job.id)) {
            current.state = 'PAUSED'; current.code = 'QUEUED_PDF_MOVED_OR_CHANGED';
            mosDocumentSave_(current);
            return 'paused';
          }
          current.state = 'COMPLETE'; current.phase = 'COMPLETE'; current.code = 'REMOVED_BEFORE_EXTRACTION';
          current.eligibilityDigest = mosDocumentDigest_([]);
          mosDocumentSave_(current);
          mosPickupFinish_(p, job.id, 'Skipped a report removed before extraction began.');
          return 'removed';
        });
        if (stopped === 'cancelled') return 'Cancelling a report.';
        if (stopped === 'paused') throw Error('QUEUED_PDF_MOVED_OR_CHANGED');
        return 'Skipped a report removed before extraction began.';
      }
    }
    const result = mosAdvanceDocument_(run.runId, job.id);
    mosDocumentRequire_(result.ready, result.code || 'DOCUMENT_STEP_FAILED');
    if (result.run.state === 'CANCELLED') return 'Cancelling a report.';
    mosDocumentRequire_(result.run.state !== 'PAUSED', result.run.code || 'DOCUMENT_PAUSED');
    return 'Processing a report.';
  }
  const ctx = mosDocumentContext_();
  const file = mosPickupFindInInput_(ctx.input, job.id);
  if (!file) {
    mosDocumentLock_(() => mosPickupFinish_(p, job.id, 'Skipped a report removed from Input.'));
    return 'Skipped a report removed from Input.';
  }
  const result = mosStartDocument_(job.id);
  mosDocumentRequire_(result.ready && result.run, result.code || 'DOCUMENT_START_FAILED');
  return 'Started a report.';
}

function mosPickupFindInInput_(input, id) {
  const files = input.getFiles();
  while (files.hasNext()) {
    const file = files.next();
    if (file.getId() === id && !file.isTrashed() && mosPickupSupportsFile_(file)) return file;
  }
  return null;
}

function mosPickupBatch_(event) {
  const p = PropertiesService.getScriptProperties();
  const work = mosPickupClaim_(p, event);
  if (!work) return;
  if (work.idle) {
    if (typeof mosStorageDaily_ === 'function') mosStorageDaily_(work.daily);
    return;
  }
  mosPickupProcess_(p, work);
}

function mosPickupClaim_(p, event) {
  // Retry acquisition only. Never replay a callback that already entered the lock.
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000) && !lock.tryLock(10000)) {
    if (event && String(event.triggerUid) === p.getProperty(MOS_PICKUP.ticket)) {
      p.setProperty(MOS_PICKUP.missed, String(event.triggerUid));
      console.warn('Pickup lock busy. The active scanner will replace this timer.');
    }
    return;
  }
  try {
    if (!event || !p.getProperty(MOS_PICKUP.clock) || String(event.triggerUid) !== p.getProperty(MOS_PICKUP.ticket)) return;
    const job = mosPickupNext_(p);
    if (!job) {
      mosPickupSchedule_(0);
      p.setProperty(MOS_PICKUP.status, 'Pickup queue complete.');
      return {idle: true, daily: p.getProperty(MOS_PICKUP.clock)};
    }
    const run = p.getProperty('MOS_DOCUMENT_SWITCH') ? null : mosDocumentRead_();
    if (run?.scheduled && run.documentId === job.id && run.state === 'RUNNING' && run.lease &&
        (run.lease.expiresAt > Date.now() || mosDocumentEngineBusy_(run))) {
      mosPickupSchedule_(1);
      return;
    }
    // A lost worker can leave a paid request unresolved. Check after its ownership window.
    return {job, recovery: mosPickupSchedule_(33)};
  } finally { lock.releaseLock(); }
}

function mosPickupProcess_(p, work) {
  let delay = 1, message, failure;
  try { message = mosPickupStep_(p, work.job); }
  catch (error) {
    failure = error.code || mosDocumentSafeCode_(error);
    delay = 0;
    message = error.code === 'DOCUMENT_CONTENT_CHANGED'
      ? 'Pickup paused because a report was replaced. Restore the original version or upload the revision as a new file.'
      : 'Pickup paused: ' + mosDocumentSafeCode_(error) + '. Check the document run and execution log.';
    console.error(mosRedact_(String(error)));
  } finally {
    mosDocumentLock_(() => {
      if (work.recovery !== p.getProperty(MOS_PICKUP.ticket)) return;
      if (failure && !p.getProperty('MOS_DOCUMENT_SWITCH') && p.getProperty(MOS_PICKUP.active) === work.job.id) {
        const run = mosDocumentRead_();
        const own = run?.scheduled && run.documentId === work.job.id;
        const job = JSON.parse(p.getProperty(MOS_PICKUP.item + work.job.id));
        const code = own && run.state === 'PAUSED' ? run.code : failure;
        const transientCode = ['LOCK_BUSY_RETRYABLE','TEMPORARY_GOOGLE_SERVICE_ERROR'].includes(code);
        const temporary = transientCode && !(own && run.state === 'PAUSED');
        if (temporary && (job.retries || 0) < 2) {
          job.retries = (job.retries || 0) + 1;
          delay = job.retries * 2;
          message = 'MOS is busy. Retrying in ' + delay + ' minutes.';
          p.setProperty(MOS_PICKUP.item + job.id, JSON.stringify(job));
        } else if ((!run || own || mosDocumentTerminal_(run)) && !(run?.lease?.expiresAt > Date.now()) &&
            (transientCode || ['DOCUMENT_CONTENT_CHANGED','QUEUED_PDF_MOVED_OR_CHANGED','EXTRACTION_SECTION_FAILED','INVALID_CAMPAIGN_CSV',
              'NO_PROGRESS_REVIEW_REQUIRED','IMPORTED_COHORT_CHANGED','COHORT_MANIFEST_CHANGED',
              'REPORT_REFRESH_INTERRUPTED','INTERRUPTED_BATCH_REVIEW_USAGE_BEFORE_RESUME','DOCUMENT_STEP_FAILED_CHECK_EXECUTION_LOG'].includes(code))) {
          job.attention = code;
          job.database = p.getProperty('CONTACT_DATABASE_SPREADSHEET_ID');
          job.extraction = p.getProperty('SPREADSHEET_DATA_EXTRACTION');
          if (own) job.checkpoint = run;
          const updates = {[MOS_PICKUP.item + job.id]: JSON.stringify(job), [MOS_PICKUP.active]: ''};
          if (own) updates[MOS_DOCUMENT_STATE] = 'null';
          p.setProperties(updates, false);
          console.warn('MOS pickup held report ' + job.id + ' (' + code + ').');
          delay = 1;
          message = 'A report needs attention. Continuing with the queue.';
        }
      }
      if (mosDocumentWasCancelled_(work.job.id) && !delay) { delay = 1; message = 'Cancelling a report.'; }
      p.setProperty(MOS_PICKUP.status, message || 'Processing interrupted.');
      mosPickupSchedule_(p.getProperty(MOS_PICKUP.clock) ? delay : 0);
    });
  }
}

function mosRetryPickupReport(token) {
  return mosDocumentLock_(() => {
    const p = PropertiesService.getScriptProperties();
    mosDocumentRequire_(!!p.getProperty(MOS_PICKUP.clock), 'PICKUP_STOPPED');
    const job = mosPickupEntries_(p.getProperties()).find(entry => entry.attention && entry.requestId === token);
    mosDocumentRequire_(!!job, 'REFRESH_QUEUE_BEFORE_RETRY');
    mosDocumentRequire_(job.database === p.getProperty('CONTACT_DATABASE_SPREADSHEET_ID') &&
      job.extraction === p.getProperty('SPREADSHEET_DATA_EXTRACTION'), 'RESTORE_REPORT_SPREADSHEETS_BEFORE_RETRY');
    if (!mosPickupHasTicket_(p)) mosPickupSchedule_(1);
    if (job.attention === 'EXTRACTION_SECTION_FAILED') {
      const saved = marketingLoadJob_(job.id);
      if (saved) {
        saved.sections.filter(section => section.failed).forEach(section =>
          Object.assign(section, {failed:false, attempts:0, nextAt:0}));
        marketingSaveJob_(saved);
      }
    }
    delete job.attention;
    job.retries = 0;
    p.setProperty(MOS_PICKUP.item + job.id, JSON.stringify(job));
    return mosGetPickupStatus();
  });
}
