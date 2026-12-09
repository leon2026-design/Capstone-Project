/**
 * 
 * Goes over all available files in the specified INPUT_FOLDER 
 * and parses them for data, adding them to the SPREADSHEET_DATA_EXTRACTION,
 * 
 * After being parsed the files will be moved to the PROCESSED_FOLDER.
 * 
 */


/**
 * Add sheet names, and their pdf type, headers, and special notes IN ORDER here!
 * 
 * Used for reports we already know everything for...
 */
const SHEET_NAMES = ["Campaign Data"];
const PDF_TYPES = ["campaign"];
const PDF_HEADERS = [["Name", "Additional Info / Stations", "Reach", "Rating", "Favorite Track", "Comments"]];
const PDF_PARSING_NOTES = ["Note: For the 'Not For Me' section, capture the Name and Additional Info only. Put in 'Not for me' in the comments section as well. "];
const PARSER_INPUT_FOLDER =
  PropertiesService.getScriptProperties()
    .getProperty("PARSER_INPUT_FOLDER");

const PARSER_OUTPUT_FOLDER =
  PropertiesService.getScriptProperties()
    .getProperty("PARSER_OUTPUT_FOLDER");

function processNewPDFs(run) {
  // Direct callers take the same run lease as the timer, so they never overlap it.
  const ownLease = !run;
  run = run || marketingClaimRun_();
  if (!run) {
    console.log("Marketing Agent: another run owns report processing; skipped.");
    return {skipped: true};
  }
  try {
    const folder = DriveApp.getFolderById(PARSER_INPUT_FOLDER);
    const targetFolder = DriveApp.getFolderById(PARSER_OUTPUT_FOLDER);
    const pickupId = typeof MOS_DOCUMENT_EXECUTION !== 'undefined' && MOS_DOCUMENT_EXECUTION?.pickupId;
    let selected = pickupId ? DriveApp.getFileById(pickupId) : null;
    const files = selected ? null : folder.getFiles();
    const stats = {processed: 0, pending: 0, blocked: 0, failed: 0, unsupported: 0, deferred: false};
    while (selected || (files && files.hasNext())) {
      const file = selected || files.next();
      selected = null;
      try {
        const type = file.getMimeType();
        const word = ["application/msword",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(type);
        const scheduledCsv = !!pickupId && type === MimeType.CSV;
        if (type === MimeType.CSV && !scheduledCsv) continue;
        if (type !== "application/pdf" && !word && !scheduledCsv) { stats.unsupported++; continue; }
        if (typeof mosDocumentWasCancelled_ === 'function' && mosDocumentWasCancelled_(file.getId())) continue;
        // Conversion is temporary; the original Word file remains the source.
        const result = marketingProcessReport_(file,
          () => word ? marketingWordPdfBlob_(file) : file.getBlob(), targetFolder, run,
          scheduledCsv ? marketingReadCampaignCsv_ : undefined);
        stats[result.state]++;
        stats.failed += result.failed;
        stats.deferred = stats.deferred || result.deferred;
      } catch (error) {
        if (error.leaseLost || error.message === 'DOCUMENT_CANCELLED_BY_USER' || pickupId && ['SHEET_CAPACITY_FAILED', 'REPORT_FINGERPRINT_NOT_SAVED',
          'DUPLICATE_REPORT_HISTORY_MISSING', 'DOCUMENT_CONTENT_CHANGED', 'INVALID_CAMPAIGN_CSV'].includes(error.code || error.message)) throw error;
        stats.failed++;
        logMarketingFailure_("REPORT", file.getId(), error);
      }
    }
    // Preserve the existing standalone CSV extraction, without a second contact import.
    try { if (!pickupId) processCsvFiles(folder, targetFolder); } catch (error) {
      stats.failed++;
      logMarketingFailure_("CSV", PARSER_INPUT_FOLDER, error);
    }
    return stats;
  } finally {
    if (ownLease) marketingReleaseRun_(run);
  }
}

function marketingWordPdfBlob_(file) {
  const converted = Drive.Files.copy({
    title: "MA temporary conversion",
    mimeType: "application/vnd.google-apps.document"
  }, file.getId(), {convert: true});
  try {
    return DriveApp.getFileById(converted.id).getAs("application/pdf");
  } finally {
    DriveApp.getFileById(converted.id).setTrashed(true);
  }
}

// The first row is the campaign header. Preserve text and let the contact importer
// apply the same field aliases and identity rules it uses for extracted PDFs.
function marketingReadCampaignCsv_(text) {
  let table;
  try {
    if (text.includes('\u0000')) throw new Error('Binary data');
    table = Utilities.parseCsv(text.replace(/^\uFEFF/, ''));
  } catch (_) {
    throw new Error('INVALID_CAMPAIGN_CSV');
  }
  const [header, ...data] = table.filter(row => row.some(trimCellText));
  if (!header || !data.length || data.some(row => row.length !== header.length)) throw new Error('INVALID_CAMPAIGN_CSV');
  const headers = header.map(canonicalCampaignReportHeader);
  const keys = headers.map(normalizeKey);
  if (keys.includes('') || new Set(keys).size !== keys.length) throw new Error('INVALID_CAMPAIGN_CSV');
  const fields = identifyContactFields(headers);
  if (!data.some(row => {
    const contact = readContactFromRow(fields, row);
    return contact['Name / DJ Alias'] || contact.Email || contact['Social Accounts'] || contact['Station / Venue / Organization'];
  })) throw new Error('INVALID_CAMPAIGN_CSV');
  return marketingCleanReportRecords_(data.map(row => Object.fromEntries(headers.map((key, index) => [key, row[index]]))));
}

/**
 * Finds CSV files, parses them, adds them to the spreadsheet, and moves them to the target folder.
 */
function processCsvFiles(folder, targetFolder) {
  const csvFiles = folder.getFilesByType(MimeType.CSV);
  const ss = SpreadsheetApp.openByUrl("https://docs.google.com/spreadsheets/d/" + SPREADSHEET_DATA_EXTRACTION + "/edit");

  while (csvFiles.hasNext()) {
    const file = csvFiles.next();
    const fileName = file.getName().replace(/\.csv$/i, "");
    
    // Parse the CSV content
    const csvData = Utilities.parseCsv(file.getBlob().getDataAsString());
    
    if (csvData.length > 0) {
      let sheet = ss.getSheetByName(fileName);
      
      // If sheet exists, maybe clear it or just create a new one with a unique name
      if (sheet) {
        // Option A: Clear existing (Uncomment if preferred)
        // sheet.clear(); 
        
        // Option B: Create unique name (Standard approach)
        sheet = ss.insertSheet(fileName + "_" + new Date().getTime());
      } else {
        sheet = ss.insertSheet(fileName);
      }

      // Write the CSV data to the sheet
      sheet.getRange(1, 1, csvData.length, csvData[0].length).setValues(csvData);
      sheet.getDataRange().setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP);
    }

    // Move to target folder
    file.moveTo(targetFolder);
    console.log("Processed CSV: " + fileName);
  }
}

/**
 * Parses the file using headers generated by gemini itself.
 * One-shot manual path; the timer uses the resumable section job instead.
 * Gemini runs without the script lock; only spreadsheet writes are locked.
 */
function parseUndefinedFile(file, blob, targetFolder) {
  if (PropertiesService.getScriptProperties().getProperty("MA_REPORT_" + file.getId()))
    return marketingWithLock_(() => marketingResumeCheckpoint_(file, targetFolder));
  const response = geminiParsePDFUndefined(typeof blob === "function" ? blob() : blob);
  if (response.getResponseCode() !== 200) {
    throw new Error("PDF extraction failed (HTTP " + response.getResponseCode() + "): " + file.getName());
  }
  const data = marketingResponseRows_(response, file.getName());
  if (!data.length) throw new Error("No report rows returned: " + file.getName());
  const records = marketingWithProvenance_(file,
    marketingCleanReportRecords_(data), new Date().toISOString());
  return marketingWithLock_(() => marketingFinalizeReport_(file, records, targetFolder));
}

function marketingWithLock_(work) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return work(); } finally { lock.releaseLock(); }
}

// Validates Gemini's flat records before anything is persisted.
function marketingCleanReportRecords_(data) {
  const owned = new Set(["reportsourceid", "reportsourceurl", "reportextractedat"]);
  return data.map((record, i) => {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new Error("Invalid report record " + (i + 1));
    }
    const cleaned = {};
    for (const [header, value] of Object.entries(record)) {
      if (owned.has(normalizeKey(header))) continue;
      const canonical = canonicalCampaignReportHeader(header);
      if (!canonical || Object.prototype.hasOwnProperty.call(cleaned, canonical) ||
          (value !== null && typeof value === "object")) {
        throw new Error("Invalid or duplicate report field: " + header);
      }
      Object.defineProperty(cleaned, canonical, {
        value: value == null ? "" : value, enumerable: true, configurable: true
      });
    }
    if (!Object.keys(cleaned).length) throw new Error("Empty report record " + (i + 1));
    return cleaned;
  });
}

// Provenance comes from Drive/the script, never from Gemini.
function marketingWithProvenance_(file, records, extractedAt) {
  return records.map(record => {
    const copy = {};
    Object.entries(record).forEach(([header, value]) => Object.defineProperty(copy, header,
      {value: value, enumerable: true, configurable: true, writable: true}));
    copy["Report Source ID"] = file.getId();
    copy["Report Source URL"] = file.getUrl();
    copy["Report Extracted At"] = extractedAt;
    return copy;
  });
}

// Caller holds the script lock. Resumes import/archive without another Gemini request.
function marketingResumeCheckpoint_(file, targetFolder, digest) {
  const props = PropertiesService.getScriptProperties();
  const checkpointKey = "MA_REPORT_" + file.getId();
  const checkpoint = JSON.parse(props.getProperty(checkpointKey));
  if (checkpoint.contentDigest) {
    marketingCheckReportDigest_(digest || marketingFullDigest_(file.getBlob().getBytes()), checkpoint.contentDigest);
  }
  const ss = SpreadsheetApp.openById(SPREADSHEET_DATA_EXTRACTION);
  const sheet = ss.getSheets().find(tab => tab.getSheetId() === checkpoint.sheetId);
  if (!sheet || sheet.getLastRow() < 2) throw new Error("Missing checkpoint report tab: " + file.getId());
  if (checkpoint.state !== "IMPORTED") {
    importReportContactsUnlocked_([sheet.getSheetId()]);
    SpreadsheetApp.flush();
    props.setProperty(checkpointKey, JSON.stringify({...checkpoint, state: "IMPORTED"}));
  }
  if (!checkpoint.duplicateOf) marketingRememberContent_(file, sheet.getSheetId(), digest);
  file.moveTo(targetFolder);
  return sheet.getSheetId();
}

// Records which imported file and report tab hold this exact content. The first valid
// import wins; an entry whose checkpoint or report tab is gone is replaced.
// Callers pass the digest computed outside the lock where possible, avoiding a Drive download here.
// The fingerprint only avoids re-extraction, so a failure here never fails the import.
function marketingRememberContent_(file, sheetId, digest) {
  const scheduled = typeof MOS_DOCUMENT_EXECUTION !== 'undefined' && MOS_DOCUMENT_EXECUTION?.pickupId;
  try {
    const props = PropertiesService.getScriptProperties();
    const key = "MA_CONTENT_" + (digest?.slice(0, 16) || marketingDigest_(file.getBlob().getBytes()));
    let current = null;
    try { current = JSON.parse(props.getProperty(key) || "null"); } catch (error) {}
    if (scheduled) {
      const exactKey = 'MA_CONTENT_SHA256_' + (digest?.length === 64 ? digest : marketingFullDigest_(file.getBlob().getBytes()));
      if (!props.getProperty(exactKey)) props.setProperty(exactKey, JSON.stringify({fileId: file.getId(), sheetId}));
    }
    if (current && current.fileId !== file.getId() && marketingContentValid_(current)) return;
    props.setProperty(key, JSON.stringify({fileId: file.getId(), sheetId: sheetId}));
  } catch (error) {
    if (scheduled) {
      const failed = new Error('REPORT_FINGERPRINT_NOT_SAVED');
      failed.code = 'REPORT_FINGERPRINT_NOT_SAVED';
      throw failed;
    }
    console.warn("Content fingerprint not recorded for " + file.getId() + ": " + String(error && error.message || error));
  }
}

// The earlier import of identical content, if its checkpoint and report tab still exist.
function marketingContentOriginal_(digest, fileId, fullDigest) {
  const props = PropertiesService.getScriptProperties();
  if (fullDigest) {
    const raw = props.getProperty('MA_CONTENT_SHA256_' + fullDigest);
    if (raw) {
      const exact = JSON.parse(raw);
      if (exact.fileId === fileId) return null;
      if (marketingContentValid_(exact)) return exact;
      const error = new Error('DUPLICATE_REPORT_HISTORY_MISSING');
      error.code = 'DUPLICATE_REPORT_HISTORY_MISSING';
      throw error;
    }
  }
  let original;
  try { original = JSON.parse(props.getProperty("MA_CONTENT_" + digest) || "null"); } catch (error) {}
  if (!original || original.fileId === fileId) return null;
  return marketingContentValid_(original) ? original : null;
}

function marketingContentValid_(original) {
  let checkpoint;
  try {
    checkpoint = JSON.parse(PropertiesService.getScriptProperties().getProperty("MA_REPORT_" + original.fileId) || "null");
  } catch (error) {}
  if (!checkpoint || checkpoint.state !== "IMPORTED" || checkpoint.sheetId !== original.sheetId) return false;
  const tabs = SpreadsheetApp.openById(SPREADSHEET_DATA_EXTRACTION).getSheets();
  return tabs.some(tab => tab.getSheetId() === original.sheetId);
}

// Another live, unblocked job for identical content. Jobs whose file was deleted, trashed or
// moved out of the input folder, or that have a permanently failed section, do not hold copies.
function marketingContentInProgress_(digest, fileId) {
  const props = PropertiesService.getScriptProperties();
  return props.getKeys().some(key => {
    if (!key.startsWith("MA_JOB_") || key === "MA_JOB_" + fileId) return false;
    const otherId = key.slice('MA_JOB_'.length);
    if (typeof mosDocumentWasCancelled_ === 'function' && mosDocumentWasCancelled_(otherId)) return false;
    try {
      const job = JSON.parse(props.getProperty(key));
      if (job.digest !== digest || job.sections.some(section => section.failed)) return false;
      const other = DriveApp.getFileById(otherId);
      if (other.isTrashed()) return false;
      const parents = other.getParents();
      while (parents.hasNext()) if (parents.next().getId() === PARSER_INPUT_FOLDER) return true;
      return false;
    } catch (error) {
      return false;
    }
  });
}

// Caller holds the script lock. Writes the complete report tab, imports it, then archives.
function marketingFinalizeReport_(file, records, targetFolder, digest) {
  const props = PropertiesService.getScriptProperties();
  const checkpointKey = "MA_REPORT_" + file.getId();
  const fullDigest = digest ? marketingFullDigest_(file.getBlob().getBytes()) : undefined;
  if (digest) marketingCheckReportDigest_(fullDigest, digest);
  if (props.getProperty(checkpointKey)) return marketingResumeCheckpoint_(file, targetFolder, fullDigest);
  const ss = SpreadsheetApp.openById(SPREADSHEET_DATA_EXTRACTION);
  const name = file.getName().replace(/\.(pdf|docx?|csv)$/i, "")
    .replace(/[\[\]:*?\/\\]/g, " ").trim().slice(0, 45) || "Report";
  let sheet = ss.getSheetByName(name);
  if (sheet && sheet.getLastRow() > 1) {
    const values = sheet.getDataRange().getDisplayValues();
    const sourceColumn = values[0].map(normalizeKey).indexOf("reportsourceid");
    if (sourceColumn >= 0 && values.slice(1).some(row => row[sourceColumn] && row[sourceColumn] !== file.getId()))
      sheet = ss.getSheetByName(name + " " + file.getId()) || ss.insertSheet(name + " " + file.getId());
  }
  sheet = sheet || ss.insertSheet(name);

  // Write the extracted records using the existing header mapping.
  appendCampaignReportRows(sheet, records);

  // Arrange and format this specific report.
  formatCampaignReportSheet(sheet);

  SpreadsheetApp.flush();
  const checkpoint = {sheetId: sheet.getSheetId(), contentDigest: fullDigest, state: "EXTRACTED"};
  props.setProperty(checkpointKey, JSON.stringify(checkpoint));

  // Import this exact tab automatically.
  importReportContactsUnlocked_([sheet.getSheetId()]);

  SpreadsheetApp.flush();
  props.setProperty(checkpointKey, JSON.stringify({...checkpoint, state: "IMPORTED"}));
  marketingRememberContent_(file, sheet.getSheetId(), fullDigest);

  //Move the PDF only after MA-04 import succeeds.
  file.moveTo(targetFolder);

  //Sync MA-05 after ContactImporter releases its Script Lock.
  try {
    const reviewStats = importIntegrationSync();
    console.log("MA-05 review sync: " + JSON.stringify(reviewStats));
  } catch (error) {
    //Keep the imported PDF and allow a separate review sync retry.
    console.error("MA-05 review sync failed: " + String(error));
  }

  return sheet.getSheetId();
}

// Preserve the existing dynamic extraction; normalize only known header labels.
function canonicalCampaignReportHeader(header) {
  const text = String(header == null ? "" : header).trim();
  const key = normalizeKey(text);
  const special = {
    name: "Name / DJ Alias", fullname: "Name / DJ Alias", contactname: "Name / DJ Alias",
    namedjalias: "Name / DJ Alias", fave: "Favorite Track", favourite: "Favorite Track",
    favoritetrack: "Favorite Track", favouritetrack: "Favorite Track",
    favoriteremix: "Favorite Track", favouriteremix: "Favorite Track",
    campaignstatus: "Campaign Status", status: "Campaign Status",
    campaignrelease: "Campaign / Release", campaignname: "Campaign / Release",
    reportgeneratedat: "Report Generated At", activitytime: "Activity Time",
    reportsourceid: "Report Source ID", reportsourceurl: "Report Source URL",
    reportextractedat: "Report Extracted At", stateregion: "State/Region"
  };
  return (Object.prototype.hasOwnProperty.call(special, key) ? special[key] : "") ||
    buildHeaderAliasLookup().get(key) || text;
}

// Collect fields from EVERY record and align writes with any existing columns.
function appendCampaignReportRows(sheet, records) {
  const width = sheet.getLastColumn();
  const headers = width ? sheet.getRange(1, 1, 1, width).getDisplayValues()[0] : [];
  const positions = new Map();
  const key = header => normalizeKey(canonicalCampaignReportHeader(header));
  headers.forEach((header, i) => {
    const k = key(header);
    if (!k || positions.has(k)) throw new Error("Blank or duplicate report header: " + header);
    positions.set(k, i);
  });
  records.forEach(record => Object.keys(record).forEach(header => {
    const k = key(header);
    if (!positions.has(k)) {
      positions.set(k, headers.length);
      headers.push(header);
    }
  }));
  const literal = value => typeof value === "string" && value.startsWith("=") ? "'" + value : value;
  let rows = records.map(record => {
    const row = Array(headers.length).fill("");
    Object.entries(record).forEach(([header, value]) => row[positions.get(key(header))] = literal(value));
    return row;
  });
  // An interrupted write before its checkpoint must not append the same extraction again.
  const extractedAt = positions.get("reportextractedat");
  const fingerprint = row => JSON.stringify(headers.map((_, i) => i === extractedAt ? "" : String(row[i] == null ? "" : row[i]).replace(/^'(?==)/, "")));
  const seen = new Set(sheet.getLastRow() > 1 ?
    sheet.getRange(2, 1, sheet.getLastRow() - 1, Math.max(1, width)).getDisplayValues().map(fingerprint) : []);
  rows = rows.filter(row => {
    const key = fingerprint(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!rows.length) return;
  const start = Math.max(2, sheet.getLastRow() + 1);
  ensureSheetColumnCapacity(sheet, headers.length);
  ensureSheetRowCapacity(sheet, start + rows.length - 1);
  if (headers.length > width)
    sheet.getRange(1, width + 1, 1, headers.length - width).setValues([headers.slice(width).map(literal)]);
  sheet.getRange(start, 1, rows.length, headers.length).setValues(rows);
}

function marketingExtractionPrompt_() {
  // Keep the original extraction approach and add campaign history fields.
  return (
  "Extract one record per recipient from all individual feedback, " +
  "Not For Me, Downloaded No Feedback, and Checked No Feedback sections. " +

  "Return only a compact JSON array of flat objects, without Markdown. " +
  "Use these exact keys when information is present: " +
  "Name / DJ Alias, First Name, Last Name, Additional Info / Stations, " +
  "Radio Station, Reach, Rating, Favorite Track, Comments, " +
  "Email Address, Phone Number, Social Media Account, " +
  "City, State/Region, Country, Music Genre, " +
  "Campaign / Release, Report Generated At, Report Section, Campaign Status, Activity Time. " +
  "Retain other recipient-specific fields if needed. " +

  "Preserve the full displayed name in Name / DJ Alias. " +
  "Separate First Name and Last Name only when clear; preserve DJ aliases. " +

  "Copy feedback and comments verbatim. " +
  "Extract recipient social URLs or handles from their entry, including comments, " +
  "into Social Media Account. Preserve platform names and exact account text " +
  "without changing the original Comments. " +

  "Report Section is the exact heading printed above the recipient's table, such as " +
  "Not For Me, Checked No Feedback or a feedback group name; leave it out when the " +
  "table has no heading of its own or the heading is not in the supplied pages. " +
  "Never assign recipients to a heading that has no rows beneath it. " +
  "Campaign Status is the recipient's own status cell copied verbatim when the table " +
  "has a status column (for example Listened 3 days ago or Downloaded No Feedback); " +
  "otherwise use the printed section heading. Preserve explicit download " +
  "and listen counts or flags in Downloaded, Downloads, Listened, or Listens. " +
  "Use Not For Me for recipients in that section. " +
  "Do not infer listening or downloads from ratings, favorite tracks, or comments. " +

  "Include the campaign artist/release in Campaign / Release and the printed " +
  "report generation date/time in Report Generated At on each recipient record. " +
  "Activity Time must contain only explicitly reported recipient activity timing; " +
  "preserve relative wording and never substitute report or release dates. " +

  "Exclude aggregate statistics, charts, publicity, and support summaries. " +
  "Include only contact details belonging to the recipient. " +
  "Omit unavailable fields. Never guess missing information or complete truncated links.");
}

// One-shot extraction used by parseUndefinedFile: every section must succeed.
function geminiParsePDFUndefined(blob) {
  const source = marketingPdfSource_(blob);
  const sections = [];
  for (const range of marketingPageRanges_(source.pageCount)) {
    const response = marketingRequestSection_(marketingSectionPayload_(source, range), range);
    if (!marketingCompleteResponse_(response)) return response;
    sections.push(marketingResponseRows_(response, "page " + range.first));
  }
  return marketingJsonResponse_(marketingCombineSections_(sections));
}

const MARKETING_PAGES_PER_REQUEST = 4;
const MARKETING_MAX_RANGES = 8;
const MARKETING_TRANSIENT_CODES = [429, 500, 502, 503, 504];
// Documented UrlFetchApp option (default 360 s); one slow request cannot consume a whole execution.
const MARKETING_GEMINI_TIMEOUT_SECONDS = 90;
// A request starts only if it would time out by this point of the execution, leaving
// the remainder of the six-minute limit for import, identity review and the output tab.
const MARKETING_REQUEST_DEADLINE_MS = 240000;
const MARKETING_MAX_SECTION_ATTEMPTS = 6;
const MARKETING_STAGING_SHEET = "MA_Section_Staging";
const MARKETING_STAGING_HEADERS = ["Job Key", "Section", "Saved At (ms)", "Records", "Data"];
const MARKETING_STAGING_CHUNK = 40000;
// The key travels only in the x-goog-api-key header: UrlFetchApp timeout and network
// errors echo the request URL, so a ?key= query string would leak into logs.
const MARKETING_GEMINI_URL = String(GEMINI_URL).split("?")[0];

// Dispatches to the configured provider (MarketingExtractionProvider.js); no fallback.
// `payload` is {data, scope} from marketingSectionPayload_, or the whole PDF as base64.
function marketingRequestSection_(payload, range) {
  payload = marketingPayload_(payload, range);
  const provider = marketingExtractionProvider_();
  if (provider.name === "openai") return marketingOpenAIRequestSection_(payload, range, provider);
  API_CALL_INVENTORY["Gemini"] = (API_CALL_INVENTORY["Gemini"] || 0) + 1;
  const started = Date.now();
  let response;
  try {
    response = marketingGeminiFetch_(payload, range);
  } catch (error) {
    marketingRecordExtractionUsage_("Gemini", "", Date.now() - started, null);
    throw error;
  }
  let usage = null;
  try {
    const meta = JSON.parse(response.getContentText()).usageMetadata;
    if (meta) usage = {input: meta.promptTokenCount, output: meta.candidatesTokenCount, reasoning: meta.thoughtsTokenCount};
  } catch (error) {}
  marketingRecordExtractionUsage_("Gemini", "", Date.now() - started, usage);
  return response;
}

function marketingGeminiFetch_(payload, range) {
  payload = marketingPayload_(payload, range);
  return UrlFetchApp.fetch(MARKETING_GEMINI_URL, {
    method: "post",
    contentType: "application/json",
    headers: { "x-goog-api-key": GEMINI_API_KEY },
    muteHttpExceptions: true,
    timeoutSeconds: MARKETING_GEMINI_TIMEOUT_SECONDS,
    payload: JSON.stringify({
      contents: [{ parts: [
        { text: marketingExtractionPrompt_() + " " + payload.scope },
        { inline_data: { mime_type: "application/pdf", data: payload.data } }
      ] }],
      generationConfig: {
        responseMimeType: "application/json",
        thinkingConfig: { thinkingLevel: "low" }
      }
    })
  });
}

// Returns the extracted JSON array; throws when the response is incomplete or malformed.
function marketingResponseRows_(response, label) {
  if (!marketingCompleteResponse_(response)) throw new Error("Incomplete PDF extraction: " + label);
  const candidate = JSON.parse(response.getContentText()).candidates[0];
  const text = (candidate.content.parts || []).map(part => part.text || "").join("").trim();
  const rows = JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "") || "[]");
  if (!Array.isArray(rows)) throw new Error("No report rows returned: " + label);
  return rows;
}

/**
 * Resumable report job used by the timer. Each page section is requested without
 * the script lock, bounded by timeoutSeconds, validated, and saved immediately to
 * the staging tab. A failed section waits with backoff while other sections and
 * reports continue. The report tab, contact import and archive run once every
 * section is saved, through the same checkpointed finalization as before.
 */
function marketingProcessReport_(file, blobFn, targetFolder, run, readTable) {
  const checkCancellation = typeof mosDocumentAssertNotCancelled_ === 'function' ? mosDocumentAssertNotCancelled_ : () => {};
  checkCancellation();
  const outcome = {state: "pending", failed: 0, deferred: false};
  const scheduled = typeof MOS_DOCUMENT_EXECUTION !== 'undefined' && MOS_DOCUMENT_EXECUTION?.pickupId;
  let attempted = false;
  const fileId = file.getId();
  if (PropertiesService.getScriptProperties().getProperty("MA_REPORT_" + fileId)) {
    const resumeDigest = marketingFullDigest_(file.getBlob().getBytes());
    marketingWithLock_(() => {
      marketingAssertOwner_(run);
      checkCancellation();
      marketingResumeCheckpoint_(file, targetFolder, resumeDigest);
      marketingDropJob_(fileId);
    });
    outcome.state = "processed";
    return outcome;
  }
  let job = marketingLoadJob_(fileId);
  if (!job) {
    // An identical report uploaded as a new Drive file reuses the earlier import.
    const originalBlob = file.getBlob();
    const fullDigest = marketingFullDigest_(originalBlob.getBytes());
    const digest = fullDigest.slice(0, 16);
    const original = marketingContentOriginal_(digest, fileId, fullDigest);
    if (original) {
      marketingWithLock_(() => {
        marketingAssertOwner_(run);
        checkCancellation();
        PropertiesService.getScriptProperties().setProperty("MA_REPORT_" + fileId, JSON.stringify(
          {sheetId: original.sheetId, state: "IMPORTED", duplicateOf: original.fileId, contentDigest: fullDigest}));
        file.moveTo(targetFolder);
      });
      console.log("Skipped " + file.getName() + " (" + fileId + "): identical content was already imported from " +
        original.fileId + "; no extraction or import was repeated.");
      outcome.state = "processed";
      return outcome;
    }
    if (marketingContentInProgress_(digest, fileId)) {
      console.log("Deferred " + file.getName() + ": identical content is still being extracted from another file.");
      outcome.deferred = true;
      return outcome;
    }
    if (readTable) {
      const records = marketingWithProvenance_(file, readTable(originalBlob.getDataAsString('UTF-8')), new Date().toISOString());
      marketingWithLock_(() => {
        marketingAssertOwner_(run);
        checkCancellation();
        marketingFinalizeReport_(file, records, targetFolder, fullDigest);
      });
      outcome.state = "processed";
      return outcome;
    }
  }
  let source = null;
  // Loads the report once per visit; a new or changed file gets a fresh job.
  const load = () => {
    if (source) return source;
    const digest = marketingDigest_(file.getBlob().getBytes());
    const blob = blobFn();
    source = marketingPdfSource_(blob);
    if (!job || job.digest !== digest) {
      job = {fileId: fileId, digest: digest, createdAt: Date.now(),
        sections: marketingPageRanges_(source.pageCount).map(range => ({
          first: range.first, last: range.last, done: false, failed: false,
          attempts: 0, nextAt: 0, error: ""
        }))};
      marketingWithLock_(() => {
        marketingAssertOwner_(run);
        checkCancellation();
        marketingDropStaged_(fileId);
        marketingSaveJob_(job);
      });
    }
    return source;
  };
  if (!job) {
    if (!marketingCanRequest_(run)) { outcome.deferred = true; return outcome; }
    load();
  }
  for (let i = 0; i < job.sections.length; i++) {
    checkCancellation();
    const section = job.sections[i];
    if (section.done || section.failed || section.nextAt > Date.now()) continue;
    if ((scheduled && attempted) || !marketingCanRequest_(run)) { outcome.deferred = true; break; }
    const pdf = load();
    if (job.sections[i] !== section) { i = -1; continue; }
    const label = file.getName() + " section " + (i + 1) + "/" + job.sections.length;
    let rows;
    const started = Date.now();
    const provider = marketingExtractionProvider_();
    try {
      const payload = marketingSectionPayload_(pdf, section);
      if (!marketingCanRequest_(run)) { outcome.deferred = true; break; }
      attempted = true;
      const response = marketingRequestSection_(payload, section);
      const code = response.getResponseCode();
      if (code !== 200) {
        const error = new Error(provider.label + " HTTP " + code + " for " + label);
        error.permanent = !MARKETING_TRANSIENT_CODES.includes(code);
        throw error;
      }
      rows = marketingCleanReportRecords_(marketingResponseRows_(response, label));
    } catch (error) {
      if (error.message === 'DOCUMENT_CANCELLED_BY_USER') throw error;
      if (marketingSplitSection_(run, job, i, error)) {
        logMarketingFailure_(provider.stage, fileId + "#" + (i + 1), error);
        i--;
        continue;
      }
      // Timeouts, network errors, HTTP 429/5xx and malformed output are retried later.
      outcome.failed++;
      marketingRecordSectionFailure_(run, job, i, error);
      logMarketingFailure_(provider.stage, fileId + "#" + (i + 1), error);
      continue;
    }
    console.log("Saved " + label + " (" + provider.label + "): " + rows.length + " records after " +
      Math.round((Date.now() - started) / 1000) + " s.");
    marketingWithLock_(() => {
      marketingAssertOwner_(run);
      const savedAt = Date.now();
      marketingStageSection_(job, i, savedAt, rows);
      if (scheduled) {
        // Commit the stage before marking this exact execution safe to recover.
        // No more provider calls or import work may follow in this invocation.
        SpreadsheetApp.flush();
        job.savedAt = savedAt;
        job.savedLease = MOS_DOCUMENT_EXECUTION.leaseId;
      }
      section.done = true;
      section.provider = provider.label + (provider.model ? " " + provider.model : "");
      section.error = "";
      marketingSaveJob_(job);
    });
  }
  if (job.sections.some(section => section.failed)) { outcome.state = "blocked"; return outcome; }
  if (!job.sections.every(section => section.done)) return outcome;
  if (scheduled && attempted) { outcome.deferred = true; return outcome; }
  if (Date.now() - run.startedAt > MARKETING_REQUEST_DEADLINE_MS) { outcome.deferred = true; return outcome; }
  marketingWithLock_(() => {
    marketingAssertOwner_(run);
    checkCancellation();
    const staged = marketingReadStaged_(job);
    const missing = job.sections.map((_, i) => i).filter(i => !staged.has(i));
    if (missing.length) {
      missing.forEach(i => { job.sections[i].done = false; });
      marketingSaveJob_(job);
      throw new Error("Staged sections " + missing.map(i => i + 1).join(",") +
        " are missing and will be requested again: " + file.getName());
    }
    // Split halves are appended to the job, so combine in page order rather than index order.
    const order = job.sections.map((_, i) => i).sort((a, b) => job.sections[a].first - job.sections[b].first);
    const combined = marketingCombineSections_(order.map(i => staged.get(i).rows));
    if (!combined.length) {
      job.sections.forEach(section => Object.assign(section,
        {done: false, failed: true, error: "No report rows returned"}));
      marketingDropStaged_(fileId);
      marketingSaveJob_(job);
      throw new Error("No report rows returned: " + file.getName());
    }
    const extractedAt = new Date(Math.max(...[...staged.values()].map(entry => entry.savedAt))).toISOString();
    marketingFinalizeReport_(file,
      marketingWithProvenance_(file, marketingCleanReportRecords_(combined), extractedAt), targetFolder, job.digest);
    marketingDropJob_(fileId);
  });
  outcome.state = "processed";
  return outcome;
}

function marketingCanRequest_(run) {
  return Date.now() - run.startedAt + MARKETING_GEMINI_TIMEOUT_SECONDS * 1000 <= MARKETING_REQUEST_DEADLINE_MS;
}

/**
 * A multi-page section that times out or exceeds the output limit is halved instead
 * of retried whole: it keeps its first half and the second half is appended, so the
 * staged indexes of completed sections never shift. Single pages use normal backoff.
 */
function marketingSplitSection_(run, job, index, error) {
  const section = job.sections[index];
  const message = String(error && error.message || error);
  if (!(error && error.splittable) && !/\bTimeout\b/i.test(message)) return false;
  if (section.last === null || section.last <= section.first) return false;
  const mid = Math.floor((section.first + section.last) / 2);
  job.sections.push({first: mid + 1, last: section.last, done: false, failed: false,
    attempts: 0, nextAt: 0, error: "", splitFrom: section.first + "-" + section.last});
  Object.assign(section, {last: mid, attempts: 0, nextAt: 0,
    error: marketingRedact_(message).slice(0, 300)});
  marketingWithLock_(() => {
    marketingAssertOwner_(run);
    marketingSaveJob_(job);
  });
  console.log("Split pages " + section.first + "-" + job.sections[job.sections.length - 1].last +
    " of " + job.fileId + " into " + section.first + "-" + mid + " and " + (mid + 1) + "-" +
    job.sections[job.sections.length - 1].last + " after: " + marketingRedact_(message).slice(0, 120));
  return true;
}

function marketingRecordSectionFailure_(run, job, index, error) {
  const section = job.sections[index];
  section.attempts++;
  section.error = marketingRedact_(error && error.message || error).slice(0, 300);
  section.failed = !!(error && error.permanent) || section.attempts >= MARKETING_MAX_SECTION_ATTEMPTS;
  // Timer runs are five minutes apart: retry after about 5, 10, 20 and 40 minutes, then hourly.
  section.nextAt = Date.now() + (Math.min(60, 5 * Math.pow(2, section.attempts - 1)) - 1) * 60000;
  marketingWithLock_(() => {
    marketingAssertOwner_(run);
    marketingSaveJob_(job);
  });
}

function marketingDigest_(bytes) {
  return marketingFullDigest_(bytes).slice(0, 16);
}

function marketingFullDigest_(bytes) {
  return Array.from(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes),
    byte => ((byte + 256) % 256).toString(16).padStart(2, "0")).join("");
}

// Older jobs and document runs stored the first 16 characters of the same hash.
function marketingCheckReportDigest_(current, expected) {
  if (current.slice(0, expected.length) !== expected) {
    const error = new Error('DOCUMENT_CONTENT_CHANGED');
    error.code = error.message;
    throw error;
  }
}

function marketingLoadJob_(fileId) {
  const raw = PropertiesService.getScriptProperties().getProperty("MA_JOB_" + fileId);
  if (!raw) return null;
  try {
    const job = JSON.parse(raw);
    if (job && Array.isArray(job.sections) && job.sections.length) return job;
  } catch (error) {}
  // An unreadable job restarts extraction; its staged rows are discarded with it.
  console.warn("Restarting unreadable extraction job for " + fileId);
  return null;
}

function marketingSaveJob_(job) {
  PropertiesService.getScriptProperties().setProperty("MA_JOB_" + job.fileId, JSON.stringify(job));
}

function marketingDropJob_(fileId) {
  marketingDropStaged_(fileId);
  PropertiesService.getScriptProperties().deleteProperty("MA_JOB_" + fileId);
}

function marketingStagingKey_(job) {
  return "job:" + job.fileId + ":" + job.digest;
}

// Caller holds the script lock. Base64 chunks keep Sheets from reinterpreting JSON text.
function marketingStageSection_(job, index, savedAt, rows) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_DATA_EXTRACTION);
  let sheet = ss.getSheetByName(MARKETING_STAGING_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(MARKETING_STAGING_SHEET);
    sheet.getRange(1, 1, 1, MARKETING_STAGING_HEADERS.length).setValues([MARKETING_STAGING_HEADERS]);
  }
  const key = marketingStagingKey_(job);
  const encoded = Utilities.base64Encode(JSON.stringify(rows), Utilities.Charset.UTF_8);
  const row = [key, index, savedAt, rows.length];
  for (let i = 0; i < encoded.length; i += MARKETING_STAGING_CHUNK)
    row.push("b64:" + encoded.slice(i, i + MARKETING_STAGING_CHUNK));
  const last = sheet.getLastRow();
  const width = Math.max(row.length, sheet.getLastColumn());
  let target = last + 1;
  if (last > 1) {
    const found = sheet.getRange(2, 1, last - 1, 2).getValues()
      .findIndex(existing => existing[0] === key && Number(existing[1]) === index);
    if (found >= 0) target = found + 2;
  }
  ensureSheetColumnCapacity(sheet, width);
  ensureSheetRowCapacity(sheet, target);
  sheet.getRange(target, 1, 1, width).setValues([row.concat(Array(width - row.length).fill(""))]);
  SpreadsheetApp.flush();
}

// Returns section index -> {savedAt, rows}; a damaged staged section is treated as missing.
function marketingReadStaged_(job) {
  const staged = new Map();
  const sheet = SpreadsheetApp.openById(SPREADSHEET_DATA_EXTRACTION).getSheetByName(MARKETING_STAGING_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return staged;
  const key = marketingStagingKey_(job);
  sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues().forEach(row => {
    if (row[0] !== key) return;
    try {
      const chunks = row.slice(4).filter(value => value !== "");
      if (!chunks.length || chunks.some(value => !String(value).startsWith("b64:"))) throw new Error("bad chunk");
      const json = Utilities.newBlob(Utilities.base64Decode(chunks.map(value => String(value).slice(4)).join("")))
        .getDataAsString("UTF-8");
      const rows = JSON.parse(json);
      if (!Array.isArray(rows) || rows.length !== Number(row[3])) throw new Error("bad record count");
      staged.set(Number(row[1]), {savedAt: Number(row[2]), rows: rows});
    } catch (error) {
      console.warn("Ignoring damaged staged section " + row[1] + " of " + job.fileId + ": " + error.message);
    }
  });
  return staged;
}

// Caller holds the script lock. Removes this file's staged sections from any job version.
function marketingDropStaged_(fileId) {
  const sheet = SpreadsheetApp.openById(SPREADSHEET_DATA_EXTRACTION).getSheetByName(MARKETING_STAGING_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return;
  const width = sheet.getLastColumn();
  const values = sheet.getRange(1, 1, sheet.getLastRow(), width).getValues();
  const prefix = "job:" + fileId + ":";
  const keep = values.filter((row, i) => i === 0 || !String(row[0]).startsWith(prefix));
  if (keep.length === values.length) return;
  sheet.getRange(1, 1, keep.length, width).setValues(keep);
  sheet.getRange(keep.length + 1, 1, values.length - keep.length, width).clearContent();
}

// Counts page objects; 0 means unknown (for example compressed object streams).
function marketingPdfPageCount_(blob) {
  try {
    const text = blob.getDataAsString("ISO-8859-1");
    return (text.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length;
  } catch (error) {
    return 0;
  }
}

// The final range is open-ended so an undercounted page total never drops pages.
function marketingPageRanges_(pages) {
  const known = pages > 0 ? pages : MARKETING_PAGES_PER_REQUEST * MARKETING_MAX_RANGES;
  const count = Math.min(MARKETING_MAX_RANGES, Math.max(1, Math.ceil(known / MARKETING_PAGES_PER_REQUEST)));
  const size = Math.ceil(known / count);
  return Array.from({length: count}, (_, i) => ({
    first: i * size + 1, last: i === count - 1 ? null : (i + 1) * size
  }));
}

function marketingPageScope_(range) {
  if (range.first === 1 && range.last === null) return "";
  return "Scope: return only recipients whose entry begins on PDF page " + range.first +
    (range.last === null ? " or any later page" : " through page " + range.last) +
    " (pages counted from 1 in file order). Use the rest of the document only for " +
    "campaign-wide fields. If no recipient entry begins in that range, return [].";
}

// Accepts the legacy whole-PDF base64 string as well as a section payload.
function marketingPayload_(payload, range) {
  return typeof payload === "string" ? {data: payload, scope: marketingPageScope_(range)} : payload;
}

function marketingPdfSource_(blob) {
  return {bytes: blob.getBytes(), pageCount: marketingPdfPageCount_(blob)};
}

/**
 * Sends only the section's pages plus context (page 1 for campaign fields, the page
 * before for a section heading, the page after for a continued entry). Section page
 * numbers stay in original numbering, so checkpoints and provenance are unchanged.
 * Falls back to the whole PDF when the file cannot be safely subset.
 */
function marketingSectionPayload_(source, range) {
  if (source.layout === undefined) {
    try { source.layout = marketingPdfLayout_(source.bytes); }
    catch (error) { source.layout = null; }
  }
  const layout = source.layout;
  const whole = () => {
    source.whole = source.whole || Utilities.base64Encode(source.bytes);
    return {data: source.whole, scope: marketingPageScope_(range)};
  };
  if (!layout) return whole();
  const total = layout.kids.length;
  const last = range.last === null ? total : Math.min(range.last, total);
  const wanted = new Set([1, range.first - 1, last + 1]);
  for (let page = range.first; page <= last; page++) wanted.add(page);
  const pages = [...wanted].filter(page => page >= 1 && page <= total).sort((a, b) => a - b);
  if (pages.length >= total || range.first > total) return whole();
  return {
    data: Utilities.base64Encode(marketingPdfPageSubset_(source.bytes, layout, pages)),
    scope: "Scope: this file is an excerpt of the report containing only original pages " +
      pages.join(", ") + "; " + pages.map((page, i) => "file page " + (i + 1) + " is original page " + page).join(", ") +
      ". Return only recipients whose entry begins on original page " + range.first +
      (last > range.first ? " through original page " + last : "") +
      ". The other pages are context for campaign-wide fields, section headings and entries " +
      "continued across a page break. If no recipient entry begins in that range, return [].",
    pages: pages
  };
}

function marketingLatin1_(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode.apply(null, Array.from(bytes.slice(i, i + 8192), b => b & 255));
  return text;
}

// Returns the balanced << >> dictionary starting at `at`, skipping strings and hex strings.
function marketingPdfDict_(text, at) {
  if (at < 0 || text.slice(at, at + 2) !== "<<") return null;
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === "(") {
      let nest = 1;
      for (i++; i < text.length && nest; i++) {
        if (text[i] === "\\") i++;
        else if (text[i] === "(") nest++;
        else if (text[i] === ")") nest--;
      }
      i--;
    } else if (c === "<" && text[i + 1] === "<") { depth++; i++; }
    else if (c === "<") { i = text.indexOf(">", i); if (i < 0) return null; }
    else if (c === ">" && text[i + 1] === ">") {
      depth--; i++;
      if (!depth) return text.slice(at, i + 1);
    }
  }
  return null;
}

/**
 * Reads the page tree of a PDF with classic cross-reference tables. Returns null
 * (whole-PDF fallback) for encrypted files, cross-reference streams, nested page
 * trees or anything unexpected.
 */
function marketingPdfLayout_(bytes) {
  const text = marketingLatin1_(bytes);
  const start = text.lastIndexOf("startxref");
  if (start < 0) return null;
  const xrefAt = Number((text.slice(start + 9, start + 40).match(/^\s*(\d+)/) || [])[1]);
  if (!(xrefAt > 0)) return null;
  const offsets = {};
  let trailer = null;
  for (let at = xrefAt, hops = 0; at > 0; hops++) {
    if (hops > 50 || text.slice(at, at + 4) !== "xref") return null;
    const word = /\s*trailer/y, head = /\s*(\d+)\s+(\d+)/y, entry = /\s*(\d{10})\s+(\d{5})\s+([nf])/y;
    let pos = at + 4;
    for (;;) {
      word.lastIndex = pos;
      if (word.test(text)) { pos = word.lastIndex; break; }
      head.lastIndex = pos;
      const h = head.exec(text);
      if (!h) return null;
      pos = head.lastIndex;
      for (let k = 0; k < Number(h[2]); k++) {
        entry.lastIndex = pos;
        const e = entry.exec(text);
        if (!e) return null;
        pos = entry.lastIndex;
        const num = Number(h[1]) + k;
        if (!(num in offsets)) offsets[num] = e[3] === "n" ? {offset: Number(e[1]), gen: Number(e[2])} : null;
      }
    }
    const dict = marketingPdfDict_(text, text.indexOf("<<", pos));
    if (!dict || /\/(Encrypt|XRefStm)\b/.test(dict)) return null;
    trailer = trailer || dict;
    const prev = dict.match(/\/Prev\s+(\d+)/);
    at = prev ? Number(prev[1]) : 0;
  }
  const ref = (dict, key) => {
    const m = dict && dict.match(new RegExp("/" + key + "\\s+(\\d+)\\s+(\\d+)\\s+R"));
    return m ? {num: Number(m[1]), gen: Number(m[2])} : null;
  };
  const object = r => {
    const o = r && offsets[r.num];
    if (!o || o.gen !== r.gen) return null;
    const header = /(\d+)\s+(\d+)\s+obj\s*/y;
    header.lastIndex = o.offset;
    const h = header.exec(text);
    return h && Number(h[1]) === r.num ? marketingPdfDict_(text, header.lastIndex) : null;
  };
  const root = ref(trailer, "Root");
  const pagesRef = ref(object(root), "Pages");
  const pages = object(pagesRef);
  if (!pages || !/\/Type\s*\/Pages\b/.test(pages)) return null;
  const kidsText = (pages.match(/\/Kids\s*\[([^\]]*)\]/) || [])[1];
  const count = Number((pages.match(/\/Count\s+(\d+)/) || [])[1]);
  if (kidsText === undefined) return null;
  const kids = [...kidsText.matchAll(/(\d+)\s+(\d+)\s+R/g)].map(m => m[1] + " " + m[2] + " R");
  if (!kids.length || kids.length !== count) return null;
  for (const kid of kids) {
    const [num, gen] = kid.split(" ").map(Number);
    const dict = object({num: num, gen: gen});
    if (!dict || !/\/Type\s*\/Page(?![a-zA-Z])/.test(dict)) return null;
  }
  const info = ref(trailer, "Info");
  const id = (trailer.match(/\/ID\s*\[[^\]]*\]/) || [])[0];
  return {
    length: text.length, xrefAt: xrefAt, kids: kids, pagesRef: pagesRef, pagesDict: pages,
    size: Number((trailer.match(/\/Size\s+(\d+)/) || [])[1]), root: root,
    trailerExtra: (info ? " /Info " + info.num + " " + info.gen + " R" : "") + (id ? " " + id : "")
  };
}

// Incremental update that redefines the page tree with the selected (1-based) pages only.
function marketingPdfPageSubset_(bytes, layout, pages) {
  const dict = layout.pagesDict
    .replace(/\/Kids\s*\[[^\]]*\]/, "/Kids [" + pages.map(page => layout.kids[page - 1]).join(" ") + "]")
    .replace(/\/Count\s+\d+/, "/Count " + pages.length);
  const pad = (value, width) => String(value).padStart(width, "0");
  const objectAt = layout.length + 1;
  const body = "\n" + layout.pagesRef.num + " " + layout.pagesRef.gen + " obj\n" + dict + "\nendobj\n";
  const append = body + "xref\n" + layout.pagesRef.num + " 1\n" +
    pad(objectAt, 10) + " " + pad(layout.pagesRef.gen, 5) + " n\r\n" +
    "trailer\n<< /Size " + layout.size + " /Root " + layout.root.num + " " + layout.root.gen + " R" +
    layout.trailerExtra + " /Prev " + layout.xrefAt + " >>\nstartxref\n" +
    (layout.length + body.length) + "\n%%EOF\n";
  const out = Array.from(bytes);
  for (let i = 0; i < append.length; i++) {
    const code = append.charCodeAt(i) & 255;
    out.push(code > 127 ? code - 256 : code);
  }
  return out;
}

function marketingCombineSections_(sections) {
  const records = [];
  const origin = [];
  const byName = new Map();
  sections.forEach((rows, r) => rows.forEach(row => {
    const name = row && typeof row === "object" ?
      normalizeKey(row["Name / DJ Alias"] || row["Name"] || "") : "";
    const prior = name ? byName.get(name) : null;
    // An entry split across a section boundary can be returned by both neighbouring
    // sections; keep the fuller copy. Same-section repeats are kept as reported.
    if (prior && prior.section !== r) {
      const filled = value => Object.values(value).filter(v => v !== "" && v != null).length;
      if (filled(row) > filled(records[prior.index])) records[prior.index] = row;
      return;
    }
    if (name) byName.set(name, {section: r, index: records.length});
    records.push(row);
    origin.push(r);
  }));
  marketingCarryReportSection_(records, origin);
  return records;
}

/**
 * A table that continues from a page outside a section's excerpt has no visible
 * heading. Its leading rows take the previous section's heading only when the row
 * evidence matches (same status wording, no rating); the inference is labelled.
 */
function marketingCarryReportSection_(records, origin) {
  const word = row => String(row["Campaign Status"] || "").trim().split(/\s+/)[0].toLowerCase();
  const plain = row => row && typeof row === "object" && !String(row["Rating"] || "").trim();
  for (let i = 1; i < records.length; i++) {
    const row = records[i], prev = records[i - 1];
    // Only the leading rows of a section, chained through rows already carried.
    if (origin[i] === origin[i - 1] && !prev["Report Section Basis"]) continue;
    if (!plain(row) || !plain(prev) || row["Report Section"] || !prev["Report Section"]) continue;
    if (!word(row) || word(row) !== word(prev)) continue;
    records[i] = Object.assign({}, row, {"Report Section": prev["Report Section"],
      "Report Section Basis": "Table continued from an earlier page"});
  }
}

function marketingCompleteResponse_(response) {
  if (response.getResponseCode() !== 200) return false;
  try {
    const candidate = (JSON.parse(response.getContentText()).candidates || [])[0];
    return !!(candidate && candidate.content &&
      (!candidate.finishReason || candidate.finishReason === "STOP"));
  } catch (error) {
    return false;
  }
}

function marketingJsonResponse_(value) {
  const body = JSON.stringify({candidates: [{finishReason: "STOP",
    content: {parts: [{text: JSON.stringify(value)}]}}]});
  return {getResponseCode: () => 200, getContentText: () => body};
}

/**
 * SWITCH CASES FOR PDF_TYPE SHEET HEADERS!
 * Adds the header for the sheet if not present...
 * 
 * sheetToUse - tells the type of PDF!
 */
function setSheetHeaders(sheetToUse, sheet){
  switch(PDF_TYPES[sheetToUse]){
    case PDF_TYPES[0]:  
      if(sheet.getLastRow() === 0){
        sheet.appendRow(PDF_HEADERS[0]);
      }
      break;
    default: 
      break;
  }
}

/**
 * Checks for docx files in the folder (input files folder)
 * Then converts them to pdfs, with the old docx reports moving to targetFolder.
 */
function checkForDocxFiles(folder, targetFolder){
  /**
   * Convert any potential docx files...
   */
  const filesToConvert = folder.getFilesByType(MimeType.MICROSOFT_WORD);
  while (filesToConvert.hasNext()){
    const file = filesToConvert.next();
    convertDocxToPdf(file.getId(), file.getName().replace(/\.(docx?|DOCX?)$/, ""), targetFolder);
  }
}


/**
 * Docx to pdf converter script!
 * 
 * fileId - file id to change from docx to pdf.
 * docName - name of the document without .docx
 * targetFolder - name of the folder to move the parsed docx to when turned to a pdf.
 */
function convertDocxToPdf(fileId, docName, targetFolder) {
  const file = DriveApp.getFileById(fileId);
  const parent = file.getParents().next();

  let pdfBlob;

  try {
    // Try direct DOCX â†’ PDF export
    const url = `https://www.googleapis.com/drive/v3/files/${fileId}/export?mimeType=application/pdf&alt=media`;
    const token = ScriptApp.getOAuthToken();
    const response = trackedFetch("Google Drive API", url, {
      headers: { Authorization: `Bearer ${token}` }
    });

    pdfBlob = response.getBlob();
  } catch (e) {
    // Fallback: convert DOCX â†’ Google Doc â†’ PDF
    const gdoc = Drive.Files.copy(
      { mimeType: "application/vnd.google-apps.document" },
      fileId
    );

    const url = `https://www.googleapis.com/drive/v3/files/${gdoc.id}/export?mimeType=application/pdf&alt=media`;
    const token = ScriptApp.getOAuthToken();
    const response = trackedFetch("Google Drive API", url, {
      headers: { Authorization: `Bearer ${token}` }
    });

    pdfBlob = response.getBlob();

    DriveApp.getFileById(gdoc.id).setTrashed(true);
  }

  pdfBlob.setName(docName + ".pdf");

  const pdfFile = parent.createFile(pdfBlob);

  targetFolder.addFile(file);
  parent.removeFile(file);

  return pdfFile.getId();
}

  // Preferred order for fields present in a processed campaign report.
  const CAMPAIGN_REPORT_COLUMN_ORDER = [
    "Name / DJ Alias",
    "First Name",
    "Last Name",
    "Role",
    "Radio Station",
    "Additional Info / Stations",
    "City",
    "State/Region",
    "State",
    "Region",
    "Country",
    "Email Address",
    "Phone Number",
    "Social Media Account",
    "Reach",
    "Rating",
    "Favorite Track",
    "Comments",
    "Music Genre",
    "Campaign / Release",
    "Campaign Status",
    "Activity Time",
    "Report Generated At"
  ];

  const CAMPAIGN_REPORT_SOURCE_COLUMNS = [
    "Report Source ID",
    "Report Source URL",
    "Report Extracted At"
  ];

  /**
   * Normalize header labels and reorder complete columns.
   * Preserve unfamiliar fields and existing data.
   */
  function formatCampaignReportSheet(sheet) {
    const width = sheet.getLastColumn();
    if (!width) return;

    const headers = sheet
      .getRange(1, 1, 1, width)
      .getDisplayValues()[0]
      .map(canonicalCampaignReportHeader);

    // Stop before changing anything if headers are ambiguous.
    const keys = headers.map(normalizeKey);

    if (
      keys.some(key => !key) ||
      new Set(keys).size !== keys.length
    ) {
      throw new Error(
        "Blank or duplicate report headers in " + sheet.getName()
      );
    }

    // Locate the actual header matching each preferred label.
    const findHeader = label =>
      headers.find(
        header => normalizeKey(header) === normalizeKey(label)
      );

    const front = CAMPAIGN_REPORT_COLUMN_ORDER
      .map(findHeader)
      .filter(Boolean);

    const source = CAMPAIGN_REPORT_SOURCE_COLUMNS
      .map(findHeader)
      .filter(Boolean);

    // Keep additional fields between the main fields and source fields.
    const known = new Set([...front, ...source]);

    const extra = headers.filter(header => !known.has(header));

    const ordered = [...front, ...extra, ...source];

    // Rename headers only. Do not rewrite existing data rows.
    sheet
      .getRange(1, 1, 1, width)
      .setValues([headers.map(asLiteralCellValue)]);

    // Move complete columns, keeping their contents together.
    ordered.forEach((header, destination) => {
      const current = headers.indexOf(header);

      if (current === destination) return;

      sheet.moveColumns(
        sheet.getRange(1, current + 1, 1, 1),
        destination + 1
      );

      // Track the updated positions after each move.
      headers.splice(
        destination,
        0,
        headers.splice(current, 1)[0]
      );
    });

    sheet
      .getRange(1, 1, 1, width)
      .setFontWeight("bold");

    sheet.setFrozenRows(1);

    sheet
      .getDataRange()
      .setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP);

    // Keep the source URL visible, but hide technical fields.
    ["Report Source ID", "Report Extracted At"].forEach(header => {
      const index = headers.indexOf(header);

      if (index !== -1) {
        sheet.hideColumns(index + 1);
      }
    });
  }

  /**
   * Format and import reports that have already been parsed.
   * Does not call Gemini or require manually entered tab IDs.
   */
  function importProcessedReportContacts() {
    const spreadsheet = SpreadsheetApp.openById(
      SPREADSHEET_DATA_EXTRACTION
    );

    // Select only nonempty tabs carrying our PDF source fields.
    const reports = spreadsheet.getSheets().filter(sheet => {
      if (
        sheet.getLastRow() < 2 ||
        !sheet.getLastColumn()
      ) {
        return false;
      }

      const headers = sheet
        .getRange(1, 1, 1, sheet.getLastColumn())
        .getDisplayValues()[0]
        .map(header =>
          normalizeKey(canonicalCampaignReportHeader(header))
        );

      return CAMPAIGN_REPORT_SOURCE_COLUMNS.every(header =>
        headers.includes(normalizeKey(header))
      );
    });

    if (!reports.length) {
      throw new Error(
        "No processed PDF report tabs with source information were found."
      );
    }

    reports.forEach(formatCampaignReportSheet);

    SpreadsheetApp.flush();
    const importStats = importReportContacts(
      reports.map(sheet => sheet.getSheetId())
    );

    SpreadsheetApp.flush();

    //Sync MA-05 after the MA-04 import finishes.
    try {
      const reviewStats = importIntegrationSync();
      console.log("MA-05 review sync: " + JSON.stringify(reviewStats));
    } catch (error) {
      //Keep the MA-04 import and allow a separate MA-05 sync retry.
      console.error("MA-05 review sync failed: " + String(error));
    }

    return importStats;
  }
