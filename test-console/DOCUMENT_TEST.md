# One real-document DEV test

**Start full document test** runs the manual one-PDF demo. It is separate from Node fixture regression tests and requires no local worker.

**Daily report pickup** begins processing around 4 p.m. Eastern and works through queued PDF, CSV, and DOCX reports one at a time. It keeps the configured extraction and contacts spreadsheets. Each new report gets its own extraction tab. Contact and campaign history accumulate in the shared database, and the scheduled run reuses completed research for contacts already linked to that report.

The daily trigger checks MOS DEV Input around 4 p.m. Eastern. While the queue is processing, a separate five-minute scan picks up additional reports. The worker schedules its next normal step after one minute and continues independently of the scan. Once the queue drains, new uploads wait for the next daily pickup.

Files first seen together are ordered by Drive creation time, with a file ID tie-breaker. A pre-existing file moved into Input can have an older creation time. Waiting reports removed from Input are skipped. Once extraction has a checkpoint, restore a missing report to Input and click **Resume** to continue safely. Upload revisions as new files. Byte-identical files are archived without repeating extraction or research.

**Pause extraction** and **Pause research** let the active batch finish before stopping. **Turn off automation** cancels future scheduled work.

Approved experiment settings: five distinct contacts per invocation (some invocations may process fewer when time runs out), extraction effort `low`, research effort `medium`, no dollar cap. The whole document's eligible imported contacts are processed over successive invocations. Each contact can have multiple platform jobs; those are not separate contacts. Policy exclusions and unusable identities are recorded separately. Research completion does not imply identity verification, independent factual correctness, or that a profile was found. Human review/publication policy is unchanged.

## Marketing setup in a fresh copy

Use the full Marketing console project, including the timer-enabled manifest. In the new project's Script Properties set `MOS_SHARED_PROJECT_FOLDER_ID`, `PARSER_INPUT_FOLDER`, `PARSER_OUTPUT_FOLDER`, `SPREADSHEET_DATA_EXTRACTION`, `CONTACT_DATABASE_SPREADSHEET_ID`, and `OPENAI_API_KEY`. Use Drive IDs for the first five values. The input and processed folders must be direct children of the shared parent. Both spreadsheets may be in that parent or one folder below it. The two folders and both spreadsheets must have names starting with `MOS DEV `.

Run `mosConfigureMarketingFromProperties_` once from the Apps Script editor and authorize access as the deployment owner. This creates the Marketing approvals for this script. Deploy the owner-only web app from that account and enable pickup in its console when ready. The developer fixture bridge has its own configuration.

## Existing MOS DEV setup

Use the existing private staging directory and isolated MOS DEV Script ID; never push the root `.clasp.json`. Include the 18 Marketing runtime files listed in the private deployment manifest, the console files, `DocumentRun.js`, and the private `Configure.js`. Do not include `Main.js`, historical private guards, production automatic callers or unrelated root scripts. The only Marketing provider changes are optional before/after paid-request accounting hooks, inactive when the document controller is absent.

The Apps Script manifest requires Drive, Sheets write, and external-request scopes. The owner must authorize them. Preserve the owner-only web-app access. `clasp status`, inspect the isolated Script ID, push only staging, and compare every remote file against staging. Publishing the normal web-app version requires an account in the owner's domain; source push alone does not update `/exec`.

1. Refresh the MOS DEV editor and run **`mosConfigureDocumentTest`**. Expected `ok:true`, `code:ONE_DOCUMENT_TEST_CONFIGURED`, `contactsPerBatch:5`, extraction low, research medium, `dollarCap:null`, `paidExecutionStarted:false`.
2. Ensure `OPENAI_API_KEY` is present in that project's Script Properties. Never include it in source or browser responses. Existing model names, time limits, page-fetch limits, and research platforms are retained.
3. Put exactly one PDF copy in **MOS DEV Input**. Other files, a second PDF, or a changed source stop the run. Do not upload the historical original itself if it must remain in its historical folder: upload/copy it instead. The selected DEV copy is moved to DEV Processed after successful import.
4. Open the updated console. It should display ready for one document; no run and no API requests yet. Press **Start full document test**, accept the explicit uncapped paid-run confirmation, and keep the page open.
5. Watch extraction sections, imported contacts, eligible/excluded counts, distinct contacts researched, platform job count, candidates, API requests, tokens and searches. The Import checkpoint must be `IMPORTED` and `archived:true` before research starts.
6. **Pause extraction** or **Pause research** stops subsequent batches after the current invocation finishes. The current batch can still make paid requests. Closing the page stops scheduling more batches after any current invocation. Reopen and **Resume** to continue. If a client loses the response, allow the 32-minute ownership window for a timed-out worker. An expired execution pauses for review instead of automatically repeating uncertain work. Never clear checkpoints, jobs or the database to recover.

Start refuses a database/extraction spreadsheet with existing data or stale extraction/cohort state. It only initializes missing Master_Contacts headers in an empty approved DEV database. It does not reset resources. Start is idempotent within a prepared session. After completion, use the explicit next-document setup below to bind fresh spreadsheets and archive the old session.

Fixture dashboard polling is now opt-in when its developer panel is expanded. While a document run is unfinished (including PAUSED), its dispatcher and new fixture requests return `DOCUMENT_RUN_ACTIVE` before taking the shared script lock or reading Drive. A second check under the lock closes the start/dispatch race. This keeps background fixture polling from competing with `djEnrichmentCreateJob`. Document progress polls are read-only, limited to one in flight, and suppressed in hidden tabs. Close all old console tabs when publishing this update: older versions retain their original polling behavior. A lock timeout pauses with `LOCK_BUSY_RETRYABLE`; use Resume after the competing execution has ended. No data/configuration reset is required.

## Properties

The private configurator sets only:

| Property | Value |
|---|---|
| `MOS_DOCUMENT_TEST_ENABLED` | `true` |
| `MOS_DOCUMENT_TEST_APPROVAL` | Private JSON binding the exact DEV script, input/output folders, two spreadsheets, shared parent and `budgetMode:UNCAPPED_ONE_DOCUMENT` |
| `MA06_MAX_CONTACTS_PER_RUN` | `5` |
| `OPENAI_REASONING_EFFORT` | `low` |
| `OPENAI_RESEARCH_REASONING_EFFORT` | `medium` |

Keep `MOS_LIVE_OPERATIONS_ENABLED`, `MOS_PAID_EXPERIMENTS_ENABLED`, `MOS_PRODUCTION_WRITES_ENABLED`, and `MOS_MEDIABASE_SUBMISSION_ENABLED` **false**. Those protect the generic/fixture dispatcher. The document controller uses the separate explicit approval above; changing a generic flag cannot authorize it. `MA06_CONTACT_IDS` is populated by the controller with only its current batch, resolved from actual imported IDs; do not enter stale contact IDs manually.

## Cost evidence and recovery

`MOS_Document_Usage` stores a STARTED receipt before each paid OpenAI request and records usage after the response, including failures with missing usage. `MOS_Document_Cohort` freezes imported IDs and eligibility. The dashboard never substitutes $0 for unknown cost. Optional existing pricing properties `OPENAI_INPUT_USD_PER_1M_TOKENS`, `OPENAI_OUTPUT_USD_PER_1M_TOKENS`, and `OPENAI_WEB_SEARCH_USD_PER_1K_CALLS` generate estimates when configured. Set rates for the actual selected models; if extraction and research have different prices, do not use a shared rate as a total estimate. Reasoning is already included in output tokens and is not billed twice in the estimate. Prices are snapshotted per request. Provider billing is authoritative: reconcile missing-usage requests and other charges there. No account billing limit is created by this console.

`MOS_DOCUMENT_RUN` holds the small controller checkpoint and execution lease. Platform job arrays/contact lists are not stored in that property; five-contact batches avoid its per-value limit. Legacy extraction and enrichment retry/lease/checkpoint bounds remain intact. A terminal extraction failure, changed bindings/cohort/PDF, out-of-cohort jobs, or repeated no-progress batches pauses the run. Transient failures may require Resume after checking the execution log; no silent reset occurs. Original report completeness still requires comparison against the PDF; a completed import proves pipeline completion, not perfect AI extraction.

## Validation

Run `node --test local-tests/*.cjs` and the focused console browser tests. `DocumentRun.test.cjs` uses the existing Apps Script VM/Sheets fixture: full 5/5/1 progression, idempotent Start, pause/resume, active/expired leases, explicit approvals, resource isolation, changed-document/cohort rejection, usage accounting, incomplete prices, and secret-free errors. Browser tests mock Google RPC; they prove UI dispatch/consent, not live provider behavior. No paid execution is part of these checks.

## Process or cancel queued reports

Add PDF, CSV, or DOCX reports to MOS DEV Input. With **Daily report pickup** enabled, Apps Script
scans the folder and works through the reports in order after the daily trigger.
All reports use the same extraction and contacts spreadsheets. You can close the
console while pickup runs and reopen it to check progress.

Use **Cancel report** and confirm to stop the current report. Saved rows, review
candidates, and usage receipts stay available. Any request already in flight can
finish and incur charges. After that batch releases its lease, daily pickup moves
on to the next waiting report. The cancelled Drive file is skipped on future scans.
An unimported report stays in Input so you can remove it or inspect it later.

For the DEV check, queue two approved sample PDFs and cancel the first once it
starts. Reopen the console after a pickup tick to check that the second advances.
Refresh the queue and confirm the first is still excluded. Use **Pause** instead
when you intend to **Resume** the same report later.

## Spreadsheet storage

Daily pickup records allocated cells across the Contacts and Extraction workbooks
and the latest extraction and research batch durations. Elapsed time includes
provider wait time.

Once every 30 days, the idle worker previews the oldest error log rows older
than 30 days. In DEV, the script owner can set the Script Property
`MOS_STORAGE_ARCHIVE_MODE` to `archive` after reviewing the preview. With this
setting, it copies and verifies up to 250 rows per daily pass before removing
them from `Marketing_Run_Log`. A full pass continues with the next daily pickup.
Archives are monthly Google Sheets in the configured shared project folder.
The Contacts workbook links them from `MOS_Storage_Archives`.

Schedule this while the source log is managed by MOS. The script lock coordinates
MOS writes. Avoid editing the diagnostic log during a storage pass. A changed
source, unexpected columns, formulas, notes, or a mismatched archive copy stops
maintenance. Check the Apps Script execution log if the archive stays pending.
The maintenance path only operates on the Marketing error log. Contacts,
report fingerprints, import links, usage, jobs, and review evidence are retained.
### Add a report from Reports

In **Reports → Daily pickup**, choose or drop one PDF, CSV, or DOCX up to 10 MB and select
**Add to queue**. Sign in with an account that can edit the configured report
Input folder. Confirm the waiting count increases, then add the same file under
a different filename and verify the count stays the same.

When Daily pickup is off, the report waits in the queue. Uploading a file does not
enable pickup or start a paid request. Enable pickup only for an approved run.

Test two representative CSV and two DOCX exports. Compare imported contacts, ratings,
comments, and campaign fields against the source. CSV expects a UTF-8 comma-separated
file with column headers in the first nonblank row. CSV extraction uses no model calls.
DOCX is temporarily converted to PDF for extraction. Contact research can use paid
requests for any format. After import, check that the original file is in Processed
and its Drive link appears in the saved results.
