const DJ_ACTIONABLE_HEADERS = [
  "Contact ID", "DJ Name", "Campaign / Release", "Engagement Status",
  "Rating", "Comments", "Favorite Remix", "Email", "Social Accounts",
  "Research Status", "Suggested Follow-Up", "Source Report", "Last Updated"
];
const MARKETING_ERROR_HEADERS = ["Timestamp", "Stage", "Source ID", "Error"];

// UrlFetchApp timeout/network errors include the request URL, which can carry an API key;
// provider error bodies can echo keys or Authorization headers.
function marketingRedact_(text) {
  return String(text)
    .replace(/([?&](?:key|api_key|access_token)=)[^&\s"']+/gi, "$1[redacted]")
    .replace(/\bBearer\s+[^\s"',]+/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_*-]{8,}/g, "sk-[redacted]");
}

function logMarketingFailure_(stage, sourceId, error) {
  error = {message: marketingRedact_(error && error.message || error)};
  console.error("Marketing Agent " + stage + " [" + sourceId + "]: " + error.message);
  const props = PropertiesService.getScriptProperties();
  const db = SpreadsheetApp.openById(props.getProperty("CONTACT_DATABASE_SPREADSHEET_ID"));
  const lock = LockService.getScriptLock();
  // The console entry above remains when the sheet log is busy.
  if (!lock.tryLock(10000)) return;
  try {
    const sheet = djIdentityEnsureReviewSheet(db, "Marketing_Run_Log", MARKETING_ERROR_HEADERS);
    ensureSheetRowCapacity(sheet, sheet.getLastRow() + 1);
    sheet.appendRow([new Date(), stage, sourceId, String(error.message)].map(asLiteralCellValue));
  } finally { lock.releaseLock(); }
}

const MARKETING_RUN_LEASE = "MA_RUN_LEASE";
// Longer than the Apps Script execution limit, so a killed run never blocks later timers.
const MARKETING_RUN_LEASE_MS = 32 * 60 * 1000;

function marketingReadLease_() {
  try {
    return JSON.parse(PropertiesService.getScriptProperties().getProperty(MARKETING_RUN_LEASE) || "null");
  } catch (error) {
    return null;
  }
}

// The lock is held only to read/write the lease, never during Gemini or Drive work.
function marketingClaimRun_() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return null;
  try {
    if (typeof marketingAutomationBlocked_ === "function" && marketingAutomationBlocked_()) return null;
    const lease = marketingReadLease_();
    if (lease && lease.expiresAt > Date.now()) return null;
    const run = {owner: Utilities.getUuid(), startedAt: Date.now()};
    PropertiesService.getScriptProperties().setProperty(MARKETING_RUN_LEASE,
      JSON.stringify({owner: run.owner, expiresAt: run.startedAt + MARKETING_RUN_LEASE_MS}));
    return run;
  } finally { lock.releaseLock(); }
}

// Caller holds the script lock. Rejects work from a run whose lease was reclaimed
// by a later timer, and renews the lease of the current owner.
function marketingAssertOwner_(run) {
  const lease = marketingReadLease_();
  if (!lease || lease.owner !== run.owner) {
    const error = new Error("Marketing Agent run lease was taken over; this run stopped without saving.");
    error.leaseLost = true;
    throw error;
  }
  PropertiesService.getScriptProperties().setProperty(MARKETING_RUN_LEASE,
    JSON.stringify({owner: run.owner, expiresAt: Date.now() + MARKETING_RUN_LEASE_MS}));
}

function marketingReleaseRun_(run) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    const lease = marketingReadLease_();
    if (lease && lease.owner === run.owner)
      PropertiesService.getScriptProperties().deleteProperty(MARKETING_RUN_LEASE);
  } finally { lock.releaseLock(); }
}

// Run manually after correcting a permanent extraction error (for example the API key).
// Saved sections are kept; only failed sections are requested again on the next timer.
function marketingRetryFailedReports() {
  return marketingWithLock_(() => {
    const lease = marketingReadLease_();
    if (lease && lease.expiresAt > Date.now())
      throw new Error("A Marketing Agent run is active; retry after it finishes.");
    const props = PropertiesService.getScriptProperties();
    let reset = 0;
    props.getKeys().filter(key => key.indexOf("MA_JOB_") === 0).forEach(key => {
      const job = marketingLoadJob_(key.slice("MA_JOB_".length));
      if (!job) return;
      job.sections.forEach(section => {
        if (!section.failed) return;
        Object.assign(section, {failed: false, attempts: 0, nextAt: 0});
        reset++;
      });
      marketingSaveJob_(job);
    });
    return reset;
  });
}

// The timer and both legacy entry points use this same workflow.
function runMarketingAgent() {
  const run = marketingClaimRun_();
  if (!run) {
    console.log("Marketing Agent: previous run still active; this timer run was skipped.");
    return {skipped: true};
  }
  resetApiInventory();
  marketingResetExtractionUsage_();
  try {
    marketingInitialize_();
    const scheduled = typeof MOS_DOCUMENT_EXECUTION !== 'undefined' && MOS_DOCUMENT_EXECUTION?.pickupId;
    if (scheduled && MOS_DOCUMENT_EXECUTION.startedAt) run.startedAt = MOS_DOCUMENT_EXECUTION.startedAt;
    const stats = processNewPDFs(run);
    // A partial scheduled PDF hasn't changed contacts. Avoid rebuilding all
    // historical reviews and actionable contacts after every saved section.
    if (scheduled && stats.pending && !stats.failed) return stats;
    stats.extraction = MARKETING_EXTRACTION_USAGE;
    marketingWithLock_(() => marketingAssertOwner_(run));
    const props = PropertiesService.getScriptProperties();
    const db = SpreadsheetApp.openById(props.getProperty("CONTACT_DATABASE_SPREADSHEET_ID"));
    const source = SpreadsheetApp.openById(SPREADSHEET_DATA_EXTRACTION);
    stats.identity = marketingSyncIdentityReviews_(db, source);
    djFollowUpSync(db);
    stats.actionable = marketingRefreshActionable_(db, source);
    console.log("Marketing Agent: " + JSON.stringify(stats));
    if (stats.failed || stats.identity.failed)
      throw new Error(stats.failed + " report(s) failed; " + stats.identity.failed +
        " identity operation(s) failed; see Marketing_Run_Log. Other reports and the actionable list were processed.");
    return stats;
  } catch (error) {
    if (error && typeof error.message === "string") error.message = marketingRedact_(error.message);
    try {
      logMarketingFailure_("RUN", "", error);
    } catch (logError) {
      console.error("Could not write Marketing_Run_Log: " + marketingRedact_(String(logError.message)));
    }
    throw error;
  } finally {
    marketingReleaseRun_(run);
    printApiInventory();
  }
}

function marketingInitialize_() {
  const props = PropertiesService.getScriptProperties();

  const required = [
    "PARSER_INPUT_FOLDER",
    "PARSER_OUTPUT_FOLDER",
    "SPREADSHEET_DATA_EXTRACTION",
    "CONTACT_DATABASE_SPREADSHEET_ID",
    marketingExtractionProvider_().keyProperty
  ];

  required.forEach(key => {
    if (!trimCellText(props.getProperty(key))) {
      throw new Error("Missing Script Property: " + key);
    }
  });

  if (
    props.getProperty("PARSER_INPUT_FOLDER") ===
      props.getProperty("PARSER_OUTPUT_FOLDER") ||
    props.getProperty("SPREADSHEET_DATA_EXTRACTION") ===
      props.getProperty("CONTACT_DATABASE_SPREADSHEET_ID")
  ) {
    throw new Error(
      "Use distinct input/output folders and extraction/contact spreadsheets."
    );
  }

  const db = SpreadsheetApp.openById(
    props.getProperty("CONTACT_DATABASE_SPREADSHEET_ID")
  );

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    let master = db.getSheetByName("Master_Contacts");

    // Create the tab if it doesn't exist.
    if (!master) {
      master = db.insertSheet("Master_Contacts");
    }

    // Add headers only when the tab is empty.
    if (master.getLastRow() === 0) {
      if (master.getMaxColumns() < MASTER_CONTACT_HEADERS.length) {
        master.insertColumnsAfter(
          master.getMaxColumns(),
          MASTER_CONTACT_HEADERS.length - master.getMaxColumns()
        );
      }

      master
        .getRange(1, 1, 1, MASTER_CONTACT_HEADERS.length)
        .setValues([MASTER_CONTACT_HEADERS])
        .setFontWeight("bold");

      master.setFrozenRows(1);
    }

    // Add campaign-history columns and validate existing headers.
    createCampaignHistoryStore(master);
  } finally {
    lock.releaseLock();
  }
}

// Install once, as the account that owns the input folders and spreadsheets.
function installMarketingAgentTrigger() {
  marketingInitialize_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const handlers = ["runMarketingAgent", "runAutomatedFunctions", "runScripts"];
    const existing = ScriptApp.getProjectTriggers().filter(trigger => handlers.includes(trigger.getHandlerFunction()));
    // Create first: a creation failure must not remove the working timer.
    ScriptApp.newTrigger("runMarketingAgent").timeBased().everyMinutes(5).create();
    existing.forEach(trigger => ScriptApp.deleteTrigger(trigger));
  } finally { lock.releaseLock(); }
}

function marketingSyncIdentityReviews_(db, source) {
  const stats = {queued: 0, linked: 0, failed: 0};
  const people = importIntegrationContacts(db);
  for (const pending of djEngagementPendingReviews(db)) {
    try {
      let reviewSheet = db.getSheetByName(DJ_IDENTITY_REVIEW_SHEET);
      let review = reviewSheet ? djIdentityFindReviewRow(reviewSheet, pending.observationId) : null;
      if (!review) {
        const {observation, result} = importIntegrationReviewResult(pending, people);
        djIdentitySaveReview(db, observation, result);
        reviewSheet = db.getSheetByName(DJ_IDENTITY_REVIEW_SHEET);
        review = djIdentityFindReviewRow(reviewSheet, pending.observationId);
      }
      if (review.values[10] === "APPROVED_LINK") {
        djEngagementLinkApproved(db, source, pending.observationId);
        stats.linked++;
      } else stats.queued++;
    } catch (error) {
      stats.failed++;
      logMarketingFailure_("IDENTITY", pending.observationId, error);
    }
  }
  return stats;
}

function marketingExplicitCount_(value) {
  const text = trimCellText(value);
  return /^(?:yes|true|downloaded|listened)$/i.test(text) ||
    (/^\d+(?:\.\d+)?$/.test(text) && Number(text) > 0);
}

function marketingEngagement_(entry) {
  const fields = entry.reportedFields || {};
  const status = entry.status;
  // Match affirmative platform statuses, not "not downloaded", "0 downloads", or favorites.
  const affirmative = verb => new RegExp("^" + verb + "\\b", "i").test(status) &&
    !new RegExp("^" + verb + "\\s*[:=-]?\\s*(?:no\\b(?!\\s+feedback)|false\\b|0\\b|not\\b)", "i").test(status);
  const downloaded = affirmative("downloaded") || /^download\s*:\s*(?:yes|true|[1-9]\d*)\b/i.test(status) ||
    marketingExplicitCount_(fields.downloaded) || marketingExplicitCount_(fields.downloads);
  const listened = affirmative("listened") ||
    marketingExplicitCount_(fields.listened) || marketingExplicitCount_(fields.listens);
  const section = trimCellText(fields.reportsection);
  return {
    status: joinUniqueLines([section && section.toLowerCase() !== String(status).trim().toLowerCase() ?
      "Report section: " + section : "", status, downloaded ? "Confirmed download" : "",
      listened ? "Confirmed listen" : "", trimCellText(entry.comments) ? "Written feedback" : ""]) ||
      "No explicit engagement reported",
    followUp: downloaded ? "THANK_YOU_DOWNLOAD" : trimCellText(entry.comments) ?
      "RESPOND_TO_FEEDBACK" : listened ? "FOLLOW_UP_LISTEN" : "NO_CONFIRMED_ENGAGEMENT"
  };
}

function marketingRefreshActionable_(db, source) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    const master = djEngagementReadSheet(
      db.getSheetByName("Master_Contacts"),
      [...MASTER_CONTACT_HEADERS, "Campaign History Data"],
      "Master_Contacts"
    );

    const rows = [];
    const verifiedByContact = djSocialProfilesByContact_(db);
    const socialCandidates = marketingReadSocialCandidates_(db);
    const research = marketingReadResearchProgress_(db);
    const historyNotes = new Map();
    const researchNotes = new Map();

    for (const row of master.rows) {
      if (!row.some(trimCellText)) continue;

      const get = header =>
        trimCellText(row[master.columns[header]]);

      const id = get("Contact ID");
      const verified = verifiedByContact.get(id) || [];

      const socialAccounts = marketingSocialAccountsDisplay_(
        get("Social Accounts"),
        verified,
        socialCandidates.get(id) || []
      );

      const progress = marketingContactResearchProgress_(
        id,
        verified,
        research
      );

      const masterHeaders = master.headers ||
        Object.keys(master.columns).sort(
          (a, b) => master.columns[a] - master.columns[b]
        );

      if (
        typeof djEnrichmentIsExcluded === "function" &&
        djEnrichmentIsExcluded(row, masterHeaders)
      ) {
        progress.label = "Research excluded";
        progress.note =
          "This contact is excluded by the existing research policy fields.";
      } else if (
        typeof djEnrichmentIdentity === "function" &&
        !djEnrichmentIdentity({
          name: get("Name / DJ Alias"),
          station: get("Station / Venue / Organization"),
          city: get("City"),
          region: get("State / Region"),
          country: get("Country")
        }).usable
      ) {
        progress.label = "Research incomplete";
        progress.note =
          "Insufficient identity information for research.";
      }

      const history = parseSavedCampaignHistory(
        get("Campaign History Data"),
        id
      );

      historyNotes.set(
        id,
        campaignHistoryPresentation(history).note
      );
      researchNotes.set(id, progress.note);

      for (const entry of history) {
        const engagement = marketingEngagement_(entry);

        rows.push([
          id,
          get("Name / DJ Alias"),
          entry.campaign,
          engagement.status,
          entry.rating,
          entry.comments,
          entry.favoriteTrack,
          get("Email"),
          socialAccounts,
          progress.label,
          engagement.followUp,
          entry.sourceUrl,
          [entry.extractedAt, entry.firstSavedAt]
            .filter(campaignExtractionTime)
            .sort()
            .pop()
        ]);
      }
    }

    const logSheet = db.getSheetByName("Import_Log");

    if (logSheet) {
      const log = djEngagementReadSheet(
        logSheet,
        CONTACT_IMPORT_LOG_HEADERS,
        "Import_Log"
      );

      for (const pending of djEngagementPendingReviews(db)) {
        try {
          const logRow = djEngagementFindUnique(
            log.rows,
            log.columns["Observation Key"],
            pending.observationId,
            "observation"
          );

          const entry = djEngagementReadSource(
            source,
            logRow,
            log.columns,
            pending.observationId
          );

          rows.push([
            "",
            pending.djReportedName,
            entry.campaign,
            marketingEngagement_(entry).status,
            entry.rating,
            entry.comments,
            entry.favoriteTrack,
            pending.email,
            pending["Social Accounts"],
            "Identity unresolved",
            "IDENTITY_REVIEW",
            entry.sourceUrl,
            entry.extractedAt
          ]);
        } catch (error) {
          console.error(
            "Actionable identity " +
            pending.observationId +
            ": " +
            error.message
          );

          rows.push([
            "",
            pending.djReportedName,
            pending.sourceTab,
            "",
            "",
            "",
            "",
            pending.email,
            pending["Social Accounts"],
            "Identity unresolved",
            "IDENTITY_REVIEW",
            pending.sourceUrl,
            ""
          ]);
        }
      }
    }

    rows.sort(
      (a, b) =>
        a[1].localeCompare(b[1]) ||
        a[2].localeCompare(b[2])
    );

    const sheet = marketingEnsureActionableSheet_(db);
    const oldRows = sheet.getLastRow();
    const matrix = [DJ_ACTIONABLE_HEADERS, ...rows];

    ensureSheetRowCapacity(sheet, matrix.length);

    sheet
      .getRange(
        1, 1,
        matrix.length,
        DJ_ACTIONABLE_HEADERS.length
      )
      .setValues(
        matrix.map(row => row.map(asLiteralCellValue))
      );

    if (rows.length) {
      // Explicit clickable links in Social Accounts.
      sheet
        .getRange(2, 9, rows.length, 1)
        .setRichTextValues(
          rows.map(row => [
            marketingSocialRichText_(row[8])
          ])
        );

      // Full campaign history on Campaign / Release.
      sheet
        .getRange(2, 3, rows.length, 1)
        .setNotes(
          rows.map(row => [
            row[0]
              ? historyNotes.get(row[0]) || ""
              : "Identity unresolved; history has not been linked to a contact."
          ])
        );

      // Platform-by-platform research details.
      sheet
        .getRange(2, 10, rows.length, 1)
        .setNotes(
          rows.map(row => [
            row[0]
              ? researchNotes.get(row[0]) || ""
              : "Research waits for a resolved Contact ID."
          ])
        );

      sheet
        .getRange(2, 9, rows.length, 2)
        .setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP);
    }

    // Remove stale output and notes if the list becomes shorter.
    if (oldRows > matrix.length) {
      const leftover = oldRows - matrix.length;

      sheet
        .getRange(
          matrix.length + 1,
          1,
          leftover,
          DJ_ACTIONABLE_HEADERS.length
        )
        .clearContent();

      const emptyNotes = Array.from(
        { length: leftover },
        () => [""]
      );

      sheet
        .getRange(matrix.length + 1, 3, leftover, 1)
        .setNotes(emptyNotes);

      sheet
        .getRange(matrix.length + 1, 10, leftover, 1)
        .setNotes(emptyNotes);
    }

    sheet.setFrozenRows(1);
    marketingFormatActionableSheet_(sheet);
    SpreadsheetApp.flush();

    return {
      rows: rows.length,
      url:
        db.getUrl().split("#")[0] +
        "#gid=" +
        sheet.getSheetId()
    };
  } finally {
    lock.releaseLock();
  }
}

// Read researched social accounts, grouped by Contact ID.
function marketingReadSocialCandidates_(db) {
  const sheet = db.getSheetByName("DJ_Enrichment_Candidates");
  const grouped = new Map();

  if (!sheet || sheet.getLastRow() < 2) return grouped;

  const values = sheet.getDataRange().getDisplayValues();
  const headers = values[0];

  const required = [
    "Contact ID",
    "Platform",
    "Candidate URL",
    "Review Status"
  ];

  required.forEach(header => {
    if (headers.indexOf(header) < 0) {
      throw new Error(
        "DJ_Enrichment_Candidates is missing " + header
      );
    }
  });

  const platforms = [
    "INSTAGRAM", "TIKTOK", "FACEBOOK", "X", "TWITTER",
    "YOUTUBE", "MIXCLOUD", "SOUNDCLOUD"
  ];

  values.slice(1).forEach(row => {
    const get = header =>
      String(row[headers.indexOf(header)] || "").trim();

    const id = get("Contact ID");
    const platform = get("Platform").toUpperCase();
    const url = get("Candidate URL");
    const status = get("Review Status").toUpperCase();

    if (
      !id ||
      !platforms.includes(platform) ||
      !/^https?:\/\//i.test(url)
    ) {
      return;
    }

    const list = grouped.get(id) || [];

    list.push({
      platform,
      url,
      rejected: status === "REJECTED"
    });

    grouped.set(id, list);
  });

  return grouped;
}


// Combine saved accounts, suggestions, and verified profiles.
// This changes the display only, not the underlying review decisions.
function marketingSocialAccountsDisplay_(
  savedAccounts,
  verified,
  candidates
) {
  const labels = {
    INSTAGRAM: "Instagram",
    TIKTOK: "TikTok",
    FACEBOOK: "Facebook",
    X: "X",
    TWITTER: "X",
    YOUTUBE: "YouTube",
    MIXCLOUD: "Mixcloud",
    SOUNDCLOUD: "SoundCloud"
  };

  // Treat equivalent URLs as the same account.
  const key = value => String(value)
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/^twitter\.com\//i, "x.com/")
    .split(/[?#]/)[0]
    .replace(/\/+$/, "")
    .toLowerCase();

  const entries = new Map();

  const add = (url, platform, status, priority) => {
    if (!url) return;

    const id = key(url);
    const existing = entries.get(id);

    if (existing && existing.priority >= priority) return;

    const label = labels[String(platform || "").toUpperCase()];

    entries.set(id, {
      priority,
      text:
        (label ? label + ": " : "") +
        url +
        " — " +
        status
    });
  };

  // Existing saved accounts are not automatically verified.
  String(savedAccounts || "")
    .split(/\r?\n/)
    .map(value => value.trim())
    .filter(Boolean)
    .forEach(line => {
      const url = line.match(
        /(?:https?:\/\/)?(?:www\.)?(?:instagram\.com|tiktok\.com|facebook\.com|x\.com|twitter\.com|youtube\.com|mixcloud\.com|soundcloud\.com)\/[^\s,;]+/i
      );

      if (url) {
        const platform = url[0]
          .replace(/^https?:\/\//i, "")
          .replace(/^www\./i, "")
          .split(".")[0];

        add(url[0], platform, "Saved account; not verified", 1);
      } else {
        add(line, "", "Saved account; not verified", 1);
      }
    });

  // Do not show rejected candidate URLs as suggestions.
  const rejected = new Set(
    candidates
      .filter(candidate => candidate.rejected)
      .map(candidate => key(candidate.url))
  );

  candidates
    .filter(candidate =>
      !candidate.rejected &&
      !rejected.has(key(candidate.url))
    )
    .forEach(candidate => {
      add(
        candidate.url,
        candidate.platform,
        "Suggested",
        2
      );
    });

  // Verified profiles take precedence over duplicate suggestions.
  verified.forEach(profile => {
    add(profile.profileUrl, profile.platform, "Verified", 3);
  });

  return [...entries.values()]
    .sort((a, b) =>
      b.priority - a.priority ||
      a.text.localeCompare(b.text)
    )
    .map(entry => entry.text)
    .join("\n");
}


// Refresh the output using saved data. No research API calls.
function refreshActionableContacts() {
  const props = PropertiesService.getScriptProperties();

  return marketingRefreshActionable_(
    SpreadsheetApp.openById(
      props.getProperty("CONTACT_DATABASE_SPREADSHEET_ID")
    ),
    SpreadsheetApp.openById(
      props.getProperty("SPREADSHEET_DATA_EXTRACTION")
    )
  );
}

// Read saved jobs once, including their latest statuses.
function marketingReadResearchProgress_(db) {
  const props = PropertiesService.getScriptProperties();

  const settings =
    typeof djEnrichmentLiveSettings_ === "function"
      ? djEnrichmentLiveSettings_(props)
      : {
          platforms: String(
            props.getProperty("MA06_PLATFORMS") || ""
          )
            .split(",")
            .map(p => p.trim().toUpperCase())
            .filter(Boolean)
        };

  const result = {
    platforms: [...new Set(settings.platforms)],
    jobs: new Map()
  };

  const sheet = db.getSheetByName("DJ_Enrichment_Jobs");

  if (!sheet || sheet.getLastRow() < 2) return result;

  const values = sheet.getDataRange().getDisplayValues();
  const headers = values[0];

  [
    "Contact ID",
    "Research Target",
    "Job Status",
    "Updated At"
  ].forEach(header => {
    if (headers.indexOf(header) < 0) {
      throw new Error(
        "DJ_Enrichment_Jobs is missing " + header
      );
    }
  });

  values.slice(1).forEach(row => {
    const get = header =>
      String(row[headers.indexOf(header)] || "").trim();

    const id = get("Contact ID");
    const platform = get("Research Target").toUpperCase();

    if (!id || !platform) return;

    const key = id + "|" + platform;
    const list = result.jobs.get(key) || [];

    list.push({
      status: get("Job Status").toUpperCase(),
      updated: Date.parse(get("Updated At")) || 0
    });

    result.jobs.set(key, list);
  });

  return result;
}


// Calculate progress across ALL selected platforms.
// A platform with no job yet still counts as waiting.
function marketingContactResearchProgress_(
  id,
  verified,
  research
) {
  if (!id) {
    return {
      label: "Identity unresolved",
      note: "No resolved Contact ID."
    };
  }

  if (!research.platforms.length) {
    return {
      label: "Research not configured",
      note: "No research platforms are configured."
    };
  }

  const finished = [
    "VERIFIED",
    "NOT_FOUND",
    "PENDING_REVIEW",
    "APPROVED_FOR_MA05",
    "REJECTED"
  ];

  const states = research.platforms.map(platform => {
    const jobs = research.jobs.get(id + "|" + platform) || [];

    const active =
      jobs.find(j => j.status === "PROCESSING") ||
      jobs.find(j => j.status === "QUEUED");

    const latest = jobs.reduce(
      (a, b) => !a || b.updated >= a.updated ? b : a,
      null
    );

    const isVerified = verified.some(
      p => String(p.platform).toUpperCase() === platform
    );

    const status = active
      ? active.status
      : isVerified
        ? "VERIFIED"
        : latest
          ? latest.status
          : "NOT_QUEUED";

    return { platform, status };
  });

  const count = states.filter(
    s => finished.includes(s.status)
  ).length;

  let label;

  if (states.some(s => s.status === "PROCESSING")) {
    label = "Researching";
  } else if (
    states.some(s =>
      ["QUEUED", "NOT_QUEUED"].includes(s.status)
    )
  ) {
    label = "Waiting for research";
  } else {
    label = count === states.length
      ? "Research finished"
      : "Research incomplete";
  }

  return {
    label,
    note:
      count + "/" + states.length + " platforms finished.\n" +
      states.map(s => s.platform + ": " + s.status).join("\n") +
      "\n\nFinished means research has an outcome, not that all accounts are verified."
  };
}


// Make each URL clickable while keeping the labels visible.
function marketingSocialRichText_(value) {
  const text = String(value || "");
  const builder = SpreadsheetApp.newRichTextValue()
    .setText(text);

  const pattern = /https?:\/\/[^\s<>]+|(?:www\.)?(?:instagram\.com|tiktok\.com|facebook\.com|x\.com|twitter\.com|youtube\.com|mixcloud\.com|soundcloud\.com)\/[^\s<>]+/gi;

  let match;

  while ((match = pattern.exec(text)) !== null) {
    const url = match[0].replace(/[.,;!?)\]]+$/, "");
    const target = /^https?:\/\//i.test(url)
      ? url
      : "https://" + url;

    builder.setLinkUrl(
      match.index,
      match.index + url.length,
      target
    );
  }

  return builder.build();
}


// Rename the old output header without clearing existing data.
function marketingEnsureActionableSheet_(db) {
  const sheet = db.getSheetByName("DJ_Actionable_Contacts");

  if (sheet) {
    const current = sheet
      .getRange(1, 1, 1, DJ_ACTIONABLE_HEADERS.length)
      .getDisplayValues()[0];

    const legacy = DJ_ACTIONABLE_HEADERS.map(
      header => header === "Research Status"
        ? "Contact Status"
        : header
    );

    if (current.every((header, i) => header === legacy[i])) {
      sheet.getRange(1, 10).setValue("Research Status");
    }

    // Preserve but hide extra columns from the earlier version.
    if (sheet.getLastColumn() >= 17) {
      const extra = sheet
        .getRange(1, 14, 1, 4)
        .getDisplayValues()[0];

      const expected = [
        "Research Status",
        "Suggested Profiles (Unverified)",
        "Research Sources",
        "Research Updated At"
      ];

      if (extra.every((header, i) => header === expected[i])) {
        sheet.getRange(1, 14).setValue("Legacy Research Status");
        sheet.hideColumns(14, 4);
      }
    }
  }

  return djIdentityEnsureReviewSheet(
    db,
    "DJ_Actionable_Contacts",
    DJ_ACTIONABLE_HEADERS
  );
}

// Format the existing output without running extraction or research.
function formatActionableContacts() {
  const props = PropertiesService.getScriptProperties();

  const db = SpreadsheetApp.openById(
    props.getProperty("CONTACT_DATABASE_SPREADSHEET_ID")
  );

  const sheet = db.getSheetByName("DJ_Actionable_Contacts");

  if (!sheet) {
    throw new Error("Refresh Actionable Contacts first.");
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    marketingFormatActionableSheet_(sheet);
  } finally {
    lock.releaseLock();
  }
}


function marketingFormatActionableSheet_(sheet) {
  const lastRow = Math.max(1, sheet.getLastRow());
  const columns = DJ_ACTIONABLE_HEADERS.length;

  sheet.setHiddenGridlines(true);
  sheet.setFrozenRows(1);

  // Freeze Contact ID and DJ Name.
  // Contact ID is hidden below, so DJ Name stays visible.
  sheet.setFrozenColumns(2);

  sheet
    .getRange(1, 1, lastRow, columns)
    .setFontFamily("Arial")
    .setFontSize(10)
    .setVerticalAlignment("top")
    .setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP);

  // Header styling.
  sheet
    .getRange(1, 1, 1, columns)
    .setBackground("#173D46")
    .setFontColor("#FFFFFF")
    .setFontWeight("bold")
    .setVerticalAlignment("middle");

  sheet.setRowHeight(1, 42);

  // Widths follow the existing column order.
  const widths = [
    120, // Contact ID — hidden
    160, // DJ Name
    240, // Campaign / Release
    170, // Engagement Status
    90,  // Rating
    280, // Comments
    190, // Favorite Remix — hidden
    210, // Email
    300, // Social Accounts
    160, // Research Status
    180, // Suggested Follow-Up
    120, // Source Report — hidden
    160  // Last Updated — hidden
  ];

  widths.forEach((width, index) => {
    sheet.setColumnWidth(index + 1, width);
  });

  // Hide supporting fields without deleting them.
  sheet.hideColumns(1);
  sheet.hideColumns(7);
  sheet.hideColumns(12, 2);

  if (lastRow > 1) {
    const backgrounds = Array.from(
      { length: lastRow - 1 },
      (_, index) => Array(columns).fill(
        index % 2 === 0 ? "#FFFFFF" : "#F1F6F7"
      )
    );

    sheet
      .getRange(2, 1, lastRow - 1, columns)
      .setBackgrounds(backgrounds);

    sheet
      .getRange(2, 2, lastRow - 1, 1)
      .setFontWeight("bold");

    sheet
      .getRange(2, 5, lastRow - 1, 1)
      .setHorizontalAlignment("center");

    sheet.setRowHeights(2, lastRow - 1, 84);
  }

  // Add or resize the filter while preserving its criteria.
  const filterRows = Math.max(2, lastRow);
  ensureSheetRowCapacity(sheet, filterRows);

  let filter = sheet.getFilter();

  if (
    filter &&
    filter.getRange().getNumRows() !== filterRows
  ) {
    const criteria = Array.from(
      { length: columns },
      (_, index) => filter.getColumnFilterCriteria(index + 1)
    );

    filter.remove();

    filter = sheet
      .getRange(1, 1, filterRows, columns)
      .createFilter();

    criteria.forEach((criterion, index) => {
      if (criterion) {
        filter.setColumnFilterCriteria(index + 1, criterion);
      }
    });
  } else if (!filter) {
    sheet
      .getRange(1, 1, filterRows, columns)
      .createFilter();
  }
}

