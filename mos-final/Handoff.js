// Editor only. Set FINAL_CHECKPOINT_FILE to the DEV snapshot file ID after
// confirming DEV pickup is off and all DEV worker executions have ended.
function importPausedCheckpoint_() {
  finalTriggerOwner_();
  const store=PropertiesService.getScriptProperties(), lock=LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p=store.getProperties();
    if (!p.FINAL_SETTINGS || !p.OPENAI_API_KEY || p.FINAL_HANDOFF || p.MOS_DOCUMENT_RUN || p.MOS_PICKUP_DAILY_CLOCK) throw Error('Finish fresh setup with pickup off before importing.');
    const file=DriveApp.getFileById(p.FINAL_CHECKPOINT_FILE);
    const snapshot=JSON.parse(file.getBlob().getDataAsString());
    if (!p.FINAL_DEV_SCRIPT_ID || snapshot.source!==p.FINAL_DEV_SCRIPT_ID ||
        !Object.keys(FINAL_BINDINGS).every(k=>snapshot.resources[k]===p[k]) || snapshot.backups?.length!==2) throw Error('Checkpoint resources or backups do not match.');
    const state=snapshot.state, run=JSON.parse(state.MOS_DOCUMENT_RUN);
    if (!snapshot.expected || new Set(snapshot.backups).size !== 2 ||
        snapshot.backups.some(id => Object.values(snapshot.resources).includes(id) || DriveApp.getFileById(id).isTrashed()))
      throw Error('Verify checkpoint counts and both backup spreadsheets.');
    if (!run.runId || run.state!=='PAUSED' || run.phase!=='RESEARCH' || !run.sharedBooks || !run.scheduled || run.lease ||
        state.MOS_PICKUP_ACTIVE!==run.documentId || JSON.parse(state['MOS_PICKUP_PDF_'+run.documentId]).id!==run.documentId) throw Error('Invalid paused research checkpoint.');
    for(const [k,v] of Object.entries(state)) {
      if (typeof v!=='string' || p[k] || !(/^(MA_(REPORT_|CONTENT_|JOB_)|MOS_PICKUP_PDF_|MOS_CANCELLED_PDF_)/.test(k) ||
        ['MOS_PICKUP_ACTIVE','MOS_DOCUMENT_RUN','MA06_CONTACT_IDS','CONTACT_REPORT_TAB_IDS'].includes(k))) throw Error('Unexpected checkpoint property.');
    }
    const db=SpreadsheetApp.openById(p.CONTACT_DATABASE_SPREADSHEET_ID);
    const cohort=db.getSheetByName('MOS_Pickup_Cohorts')?.getDataRange().getDisplayValues().filter(row=>row[0]===run.runId);
    if (!cohort?.length || new Set(cohort.map(row=>row[1])).size!==cohort.length) throw Error('Saved cohort is missing or inconsistent.');
    const jobs=db.getSheetByName('DJ_Enrichment_Jobs')?.getDataRange().getDisplayValues();
    const ids=new Set(cohort.map(row=>row[1]));
    if(!jobs || jobs.some(row=>ids.has(row[1]) && row[5]==='PROCESSING')) throw Error('Review outstanding research jobs before handoff.');
    try {
      store.setProperties(state,false);
      const progress=mosGetDocumentStatus().run, queue=mosGetPickupStatus();
      if (progress?.runId !== run.runId || progress.state !== 'PAUSED' || progress.busy ||
          ['contactsImported','eligibleContacts','contactsResearched','platformJobs','candidates'].some(k=>progress[k]!==snapshot.expected[k]) ||
          queue.queuedCount!==snapshot.expected.queuedCount || (queue.attention?.count || 0)!==snapshot.expected.heldCount)
        throw Error('Production progress differs from DEV. Keep pickup off and review both checkpoints.');
      store.setProperty('FINAL_HANDOFF','verified');
    } catch (e) {
      for (const key of Object.keys(state)) store.deleteProperty(key);
      throw e;
    }
    console.log('Restored paused run '+run.runId+' with '+cohort.length+' cohort rows. Compare the Reports counts before enabling pickup and selecting Resume.');
  } finally {lock.releaseLock();}
}
