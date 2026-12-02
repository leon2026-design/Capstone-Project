# One real-document DEV test

This controller processes one PDF using the existing Marketing Agent. It is separate from Node fixture regression tests and requires no local worker. Start full document test starts the manual workflow. The separate daily pickup control enables a background scan of MOS DEV Input around 4 p.m. Eastern. It queues new PDFs and schedules successive processing and research batches without an open page. Daily pickup keeps the configured extraction and contacts spreadsheet IDs across reports. A new report gets an extraction tab, and confirmed contacts are added or matched in the shared database. The scheduled run tracks contacts linked to that report and reuses completed research. Turn off automation cancels future scheduled work. The folder is also checked every five minutes without starting processing. Files first seen together are ordered by Drive creation time, with a file ID tie-breaker. A pre-existing file moved into Input may have an older creation time. Waiting reports removed from Input are skipped. If a report is removed after extraction starts, restore it and resume so the job can retain its checkpoints. Pause extraction or Pause research lets the active batch finish before stopping. Already completed or identical reports are archived without repeating extraction or research.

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
6. **Pause extraction** or **Pause research** stops subsequent batches after the current invocation finishes. The current batch can still make paid requests. Closing the page stops scheduling more batches after any current invocation. Reopen and **Resume** to continue. If a client loses the response, wait up to seven minutes for the lease. An expired execution pauses for review instead of automatically repeating uncertain work. Never clear checkpoints, jobs or the database to recover.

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

## Prepare another sponsor demo

Finish the existing run first. Create two genuinely empty spreadsheets (no headers),
with names beginning `MOS DEV `, inside the same Extraction and Contacts folders
as the currently configured spreadsheets. Paste their links in **Prepare another
document demo** and confirm **Prepare next document**. Setup rejects reused IDs,
nonempty sheets, wrong folders, unfinished runs and outstanding engine leases.

Setup writes and reads back a private JSON checkpoint archive in the approved
Processed folder before changing active bindings. Previous spreadsheets, data,
PDFs and usage sheets are not changed. Only archived session checkpoint keys are
removed from active Script Properties; keys, models and generic safety flags are
retained. Archive files contain private run state; keep them private and out of Git.
Do not rerun the old private configurator: it targets the original spreadsheets.

If setup is interrupted, document calls and fixture dispatch fail closed. Reopen
the page and use the same pending setup, shown in the form, to finish it. Never
clear the setup guard or manually delete checkpoint properties.

After setup, add exactly one PDF to Input, refresh, and separately confirm Start.
Extraction imports the report; research pauses after each invocation that makes
progress (up to five contacts). Review results/usage, then explicitly choose
**Continue next batch**. This is not a dollar spending cap: extraction and each
contact can make multiple paid requests. Nothing runs merely by preparing sheets
or dropping a PDF into Input. The page must stay open for each active batch.

Deployment requires the updated `DocumentRun.js`, `Bridge.js`, and `Index.html`
in the existing reviewed private staging project and an owner-published web-app
version. No new scopes or triggers are needed. Closing old console tabs avoids
old polling code continuing against the new version.
