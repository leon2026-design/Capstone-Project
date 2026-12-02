/** Drop-folder automation. Install once; one bounded phase per timer execution. */
const MARKETING_AUTOMATION_LEASE = "MA_AUTOMATION_LEASE";
let marketingAutomationOwner_ = "";

function marketingAutomationLeaseValue_(key) {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || "null"); }
  catch (_) { return null; }
}

// Direct/manual workers must not overlap the scheduled worker.
function marketingAutomationBlocked_() {
  const lease = marketingAutomationLeaseValue_(MARKETING_AUTOMATION_LEASE);
  return !!(lease && lease.expiresAt > Date.now() && lease.id !== marketingAutomationOwner_);
}

function marketingAutomationCheckDatabase_() {
  const p = PropertiesService.getScriptProperties();
  if (p.getProperty("MOS_DOCUMENT_TEST_ENABLED") === "true") {
    throw new Error("The MOS single-document test controller is enabled. Install continuous automation in the regular workflow-test project instead.");
  }
  const benchmark = marketingAutomationLeaseValue_("BENCHMARK_ACTIVE_STATE");
  if (benchmark && benchmark.sourceId === p.getProperty("CONTACT_DATABASE_SPREADSHEET_ID")) {
    throw new Error("This database belongs to an active benchmark. Use a separate workflow-test contact spreadsheet.");
  }
}

function marketingAutomationClaim_() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return null;
  try {
    const p = PropertiesService.getScriptProperties();
    if (p.getProperty("MARKETING_AUTOMATION_ENABLED") !== "true") return null;
    for (const key of [MARKETING_AUTOMATION_LEASE, "MA_RUN_LEASE", "MA06_ENRICHMENT_LEASE"]) {
      const lease = marketingAutomationLeaseValue_(key);
      if (lease && lease.expiresAt > Date.now()) return null;
    }
    const lease = {id: Utilities.getUuid(), expiresAt: Date.now() + 7 * 60 * 1000};
    p.setProperty(MARKETING_AUTOMATION_LEASE, JSON.stringify(lease));
    marketingAutomationOwner_ = lease.id;
    return lease;
  } finally { lock.releaseLock(); }
}

/** Run once from the editor. Reinstalling leaves exactly one timer for these workers. */
function installMarketingAutomation() {
  marketingAutomationCheckDatabase_();
  marketingInitialize_();
  const p = PropertiesService.getScriptProperties();
  for (const key of ["OPENAI_API_KEY", "OPENAI_RESEARCH_MODEL", "MA06_PLATFORMS"]) {
    if (!String(p.getProperty(key) || "").trim()) throw new Error("Set " + key + " before installing automation.");
  }
  const settings = djEnrichmentLiveSettings_(p);
  if (!settings.platforms.length || new Set(settings.platforms).size !== settings.platforms.length ||
      settings.platforms.some(platform => !DJ_ENRICHMENT_PLATFORMS.includes(platform))) {
    throw new Error("MA06_PLATFORMS must contain unique supported platforms.");
  }
  const config = djEnrichmentOpenAIConfig_();
  if (settings.budgetMs - 30000 <= config.timeoutSeconds * 1000) {
    throw new Error("Research timeout leaves no execution budget. Reduce OPENAI_RESEARCH_TIMEOUT_SECONDS.");
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    for (const key of [MARKETING_AUTOMATION_LEASE, "MA_RUN_LEASE", "MA06_ENRICHMENT_LEASE"]) {
      const lease = marketingAutomationLeaseValue_(key);
      if (lease && lease.expiresAt > Date.now()) throw new Error("Wait for active processing to finish before installing.");
    }
    const handlers = ["runMarketingAutomation", "runMarketingAgent", "runAutomatedFunctions",
      "runScripts", "runDJEnrichmentLive"];
    const old = ScriptApp.getProjectTriggers().filter(t => handlers.includes(t.getHandlerFunction()));
    // Create first so a creation failure leaves previous timers intact.
    ScriptApp.newTrigger("runMarketingAutomation").timeBased().everyMinutes(1).create();
    old.forEach(t => ScriptApp.deleteTrigger(t));
    p.setProperty("MARKETING_AUTOMATION_ENABLED", "true");
    if (!p.getProperty("MA_AUTOMATION_NEXT_PHASE")) p.setProperty("MA_AUTOMATION_NEXT_PHASE", "REPORTS");
    console.log("Automation installed. Reports and research run in separate resumable timer executions.");
  } finally { lock.releaseLock(); }
}

/** Stops future scheduled work; it does not cancel an execution already in progress. */
function stopMarketingAutomation() {
  PropertiesService.getScriptProperties().setProperty("MARKETING_AUTOMATION_ENABLED", "false");
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === "runMarketingAutomation")
    .forEach(t => ScriptApp.deleteTrigger(t));
}

function runMarketingAutomation() {
  marketingAutomationCheckDatabase_();
  const lease = marketingAutomationClaim_();
  if (!lease) return {skipped: true};
  const p = PropertiesService.getScriptProperties();
  const phase = p.getProperty("MA_AUTOMATION_NEXT_PHASE") === "RESEARCH" ? "RESEARCH" : "REPORTS";
  // Advance before work so a timeout or one bad report cannot starve the other phase.
  p.setProperty("MA_AUTOMATION_NEXT_PHASE", phase === "REPORTS" ? "RESEARCH" : "REPORTS");
  const status = {phase, startedAt: new Date().toISOString()};
  try {
    if (phase === "REPORTS") {
      status.result = runMarketingAgent();
    } else {
      const db = SpreadsheetApp.openById(p.getProperty("CONTACT_DATABASE_SPREADSHEET_ID"));
      const contactIds = marketingAutomationContactIds_(db);
      status.result = contactIds.length ? runDJEnrichmentLive({contactIds}) : {eligibleContacts: 0};
      const source = SpreadsheetApp.openById(p.getProperty("SPREADSHEET_DATA_EXTRACTION"));
      djFollowUpSync(db);
      marketingRefreshActionable_(db, source);
    }
    const db = SpreadsheetApp.openById(p.getProperty("CONTACT_DATABASE_SPREADSHEET_ID"));
    status.outcome = "COMPLETED_BATCH";
    return status;
  } catch (error) {
    status.outcome = "ERROR";
    status.error = marketingRedact_(error.message || error);
    logMarketingFailure_("AUTOMATION_" + phase, "", error);
    throw error;
  } finally {
    status.finishedAt = new Date().toISOString();
    console.log("Marketing automation: " + JSON.stringify(status));
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      p.setProperty("MA_AUTOMATION_LAST_RUN", JSON.stringify(status));
      const current = marketingAutomationLeaseValue_(MARKETING_AUTOMATION_LEASE);
      if (current && current.id === lease.id) p.deleteProperty(MARKETING_AUTOMATION_LEASE);
    } finally { marketingAutomationOwner_ = ""; lock.releaseLock(); }
  }
}

// All resolved campaign contacts, not just people giving positive feedback.
// No name matching here: only persistent Contact IDs already linked by the importer.
function marketingAutomationContactIds_(db) {
  const sheet = db.getSheetByName("DJ_Actionable_Contacts");
  if (!sheet || sheet.getLastRow() < 2) return [];
  const values = sheet.getDataRange().getDisplayValues();
  const index = values[0].indexOf("Contact ID");
  if (index < 0) throw new Error("DJ_Actionable_Contacts is missing Contact ID.");
  const eligible = new Set(djEnrichmentReadTargets(db).filter(t => t.contactId).map(t => t.contactId));
  return [...new Set(values.slice(1).map(row => String(row[index]).trim())
    .filter(id => id && eligible.has(id)))];
}

/** Append research visibility to the existing user-facing tab. Never publish as verified. */
function marketingPublishResearch_(db) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = db.getSheetByName("DJ_Actionable_Contacts");
    if (!sheet) return;
    const rows = sheet.getDataRange().getDisplayValues();
    const idIndex = rows[0].indexOf("Contact ID");
    if (idIndex < 0) throw new Error("DJ_Actionable_Contacts is missing Contact ID.");
    const read = name => {
      const tab = db.getSheetByName(name);
      if (!tab || tab.getLastRow() < 2) return [];
      const values = tab.getDataRange().getDisplayValues();
      return values.slice(1).map(row => Object.fromEntries(values[0].map((h, i) => [h, row[i]])));
    };
    const jobs = read("DJ_Enrichment_Jobs");
    const candidates = read("DJ_Enrichment_Candidates");
    const profiles = read("DJ_Social_Profiles");
    const eligible = new Set(marketingAutomationContactIds_(db));
    const platforms = djEnrichmentLiveSettings_(PropertiesService.getScriptProperties()).platforms;
    const headers = ["Research Status", "Suggested Profiles (Unverified)", "Research Sources", "Research Updated At"];
    const output = [headers, ...rows.slice(1).filter(row => row.slice(0, DJ_ACTIONABLE_HEADERS.length)
      .some(value => String(value).trim())).map(row => {
      const id = row[idIndex];
      if (!id) return ["IDENTITY_REVIEW_REQUIRED", "", "", ""];
      if (!eligible.has(id)) return ["NOT_ELIGIBLE", "", "", ""];
      return marketingResearchSummary_(id, platforms, jobs, candidates, profiles);
    })];
    const column = DJ_ACTIONABLE_HEADERS.length + 1;
    if (column + headers.length - 1 > sheet.getMaxColumns()) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(), column + headers.length - 1 - sheet.getMaxColumns());
    }
    const current = sheet.getRange(1, column, 1, headers.length).getDisplayValues()[0];
    if (current.some((value, i) => value && value !== headers[i])) {
      throw new Error("Extra columns in DJ_Actionable_Contacts conflict with research columns; preserve them before installing.");
    }
    sheet.getRange(1, column, output.length, headers.length)
      .setValues(output.map(row => row.map(asLiteralCellValue)));
    if (rows.length > output.length) {
      sheet.getRange(output.length + 1, column, rows.length - output.length, headers.length).clearContent();
    }
    sheet.getRange(1, column, 1, headers.length).setFontWeight("bold");
  } finally { lock.releaseLock(); }
}

function marketingResearchSummary_(id, platforms, allJobs, allCandidates, allProfiles) {
  const jobs = allJobs.filter(j => j["Contact ID"] === id && platforms.includes(j["Research Target"]));
  const profiles = allProfiles.filter(p => p["Contact ID"] === id && p["Verification Status"] === "VERIFIED");
  const verifiedUrls = new Set(profiles.map(p => p["Profile URL"]));
  const candidates = allCandidates.filter(c => c["Contact ID"] === id && platforms.includes(c.Platform) &&
    c["Review Status"] !== "REJECTED" && !verifiedUrls.has(c["Candidate URL"]));
  const statuses = platforms.map(platform => {
    const job = jobs.filter(j => j["Research Target"] === platform).pop();
    const state = profiles.some(p => p.Platform.toUpperCase() === platform) ? "VERIFIED" :
      candidates.some(c => c.Platform === platform) ? "CANDIDATES_NEED_REVIEW" :
      job ? job["Job Status"] : "WAITING_FOR_RESEARCH";
    return platform + ": " + state;
  });
  const unique = values => [...new Set(values.filter(Boolean))].join("\n");
  // One displayed entry per contact/platform/profile; retain every raw evidence record.
  const links = unique(candidates.map(c => c.Platform + ": " + (c["Candidate URL"] || c["Candidate Value"])));
  const sources = unique(candidates.map(c => c["Source URL"]));
  const updated = [...jobs.map(j => j["Updated At"]), ...candidates.map(c => c["Last Checked"])]
    .filter(Boolean).sort().pop() || "";
  return [statuses.join("\n"), links, sources, updated];
}
