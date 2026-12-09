// Editor-only utility for the existing MOS DEV script. Run after monitoring
// the current execution to completion and turning daily pickup off in DEV.
function exportPausedCheckpoint_() {
  if (ScriptApp.getScriptId() !== PropertiesService.getScriptProperties().getProperty('FINAL_DEV_SCRIPT_ID')) throw Error('Use the DEV project.');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties().getProperties();
    const run = JSON.parse(p.MOS_DOCUMENT_RUN || 'null');
    if (run?.state !== 'PAUSED' || run.phase !== 'RESEARCH' || !run.scheduled || !run.sharedBooks || run.lease ||
        p.MOS_DOCUMENT_SWITCH || p.MOS_PICKUP_DAILY_CLOCK || p.MOS_PICKUP_BATCH_CLOCK || p.MOS_PICKUP_SCAN_CLOCK ||
        p.MA_RUN_LEASE || p.MA06_ENRICHMENT_LEASE || p.MOS_PICKUP_ACTIVE !== run.documentId ||
        !p['MOS_PICKUP_PDF_' + run.documentId]) throw Error('A paused scheduled research run with no active worker is required.');
    const state = Object.fromEntries(Object.entries(p).filter(([k]) => /^(MA_(REPORT_|CONTENT_|JOB_)|MOS_PICKUP_PDF_|MOS_CANCELLED_PDF_)/.test(k) ||
      ['MOS_PICKUP_ACTIVE','MOS_DOCUMENT_RUN','MA06_CONTACT_IDS','CONTACT_REPORT_TAB_IDS'].includes(k)));
    const resources = Object.fromEntries(MOS_RESOURCE_KEYS.map(k=>[k,p[k]]));
    const stamp = new Date().toISOString();
    const backups = [p.CONTACT_DATABASE_SPREADSHEET_ID,p.SPREADSHEET_DATA_EXTRACTION].map(id =>
      DriveApp.getFileById(id).makeCopy('MOS pre-handoff '+stamp+' '+id.slice(-6),DriveApp.getRootFolder()).getId());
    const progress = mosGetDocumentStatus().run;
    if (!progress || progress.runId !== run.runId || progress.state !== 'PAUSED') throw Error('Could not verify DEV progress.');
    const queue = mosGetPickupStatus();
    const expected = {contactsImported:progress.contactsImported, eligibleContacts:progress.eligibleContacts,
      contactsResearched:progress.contactsResearched, platformJobs:progress.platformJobs, candidates:progress.candidates,
      queuedCount:queue.queuedCount, heldCount:queue.attention?.count || 0};
    const snapshot = {source:ScriptApp.getScriptId(),stamp,resources,backups,state,expected,exportedBy:Session.getEffectiveUser().getEmail()};
    const file = DriveApp.createFile('MOS paused checkpoint '+stamp+'.json', JSON.stringify(snapshot), MimeType.PLAIN_TEXT);
    console.log('Checkpoint file ID '+file.getId()+' for paused run '+run.runId+' '+JSON.stringify(expected)+'. Share the snapshot and both backup sheets with the MOS FINAL administrator if needed.');
  } finally {lock.releaseLock();}
}
