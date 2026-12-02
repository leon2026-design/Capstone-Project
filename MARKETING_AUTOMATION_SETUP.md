# Scheduled report ingestion and contact research

This implementation was checked against main commit `b562c24`; the relevant core files
are unchanged from `f107605`. It is on
`feature/marketing-automation-current-main`. It is not deployed or merged. Preserve any newer changes
in your checkout when applying the diff.

## Files

- Add `MarketingAutomation.js` (Apps Script displays it as `.gs`).
- Update `DJEnrichmentLive.js`: optional automatic contact cohort, queued-job scoping,
  shared automation lease check, and compatibility with the benchmark cache switch.
- Update `DJEnrichment.js`: allow the worker to process only the selected queued Job IDs.
- Update `MarketingAgent.js`: prevent direct report runs overlapping a scheduled execution.
- Add/run `local-tests/MarketingAutomation.test.cjs` and updated regression tests.

No changes to parser prompts, model selection, source matching, contact IDs, history storage,
candidate approval, or MA-05 profile verification are included.

## One-time setup

Use an isolated workflow-test Apps Script project with the full MA-06 code, separate from
the benchmark database. A project with `BENCHMARK_ACTIVE_STATE` pointing at its contact
database is deliberately blocked. Do not erase benchmark state to bypass that check.

The uploaded MOS document controller is a separate one-document test harness. It requires
fresh databases, a frozen entire-database cohort, exactly one PDF, and a matching execution
context before paid requests. Continuous automation reuses the same underlying marketing
and enrichment workers; it does not rename or strip the MOS policy/accounting functions.
Leave that console intact. Install these changes in the regular workflow-test project based
on repository main. `MOS_DOCUMENT_TEST_ENABLED=true` blocks this scheduler there to prevent
two incompatible controllers running together. Do not simply disable the MOS flag: the
separate console may also have request hooks not present in main.

Set these Script Properties:

| Property | Value |
| --- | --- |
| PARSER_INPUT_FOLDER | Input folder ID; actual reports, not shortcuts |
| PARSER_OUTPUT_FOLDER | Different processed folder ID |
| SPREADSHEET_DATA_EXTRACTION | Extracted report spreadsheet ID |
| CONTACT_DATABASE_SPREADSHEET_ID | Different workflow-test contact spreadsheet ID |
| MARKETING_EXTRACTION_PROVIDER | Your working `openai` or `gemini` configuration |
| OPENAI_API_KEY | Working research API key; also used for OpenAI extraction |
| OPENAI_RESEARCH_MODEL | The model you successfully tested for research |
| OPENAI_RESEARCH_REASONING_EFFORT | Your tested value, e.g. `low` |
| OPENAI_RESEARCH_TIMEOUT_SECONDS | `90` |
| MA06_PLATFORMS | `INSTAGRAM,TIKTOK` for the first live workflow test |
| MA06_MAX_CONTACTS_PER_RUN | `3` |
| MA06_MAX_PAGE_FETCHES | `4` |
| MA06_TIME_BUDGET_SECONDS | `210` |
| MA_R1_DISABLE_CACHE | `false` for the normal workflow, not a controlled benchmark |

Keep the working extraction provider's key/model properties as well: OpenAI extraction uses
`OPENAI_EXTRACTION_MODEL`; Gemini uses `GEMINI_API_KEY` and the existing parser configuration.
The contact spreadsheet must already have the established `Master_Contacts` headers. The
installer validates the existing database; it does not create a blank contact database.

Automatic runs ignore `MA06_CONTACT_IDS` and obtain IDs from the resolved campaign contacts
in `DJ_Actionable_Contacts`. You may remove that manual filter in the workflow project.
Names are never used as substitutes for Contact IDs. Opted-out contacts are excluded.

Confirm the account installing the timer can read and move the reports and edit both sheets.
Only one account should install the timer: Apps Script trigger listings are owner-specific.

Deploy to the isolated project. If using clasp, inspect `.clasp.json` for the correct test
Script ID, run `clasp status`, and then `clasp push` from your complete project checkout.
Do not push this four-file change as an otherwise empty Apps Script project.

Run `installMarketingAutomation()` once and complete the requested Google authorization.
It installs one timer every minute and replaces the current account's old timers for
`runScripts`, `runAutomatedFunctions`, `runMarketingAgent`, and `runDJEnrichmentLive`.
It does not launch paid research inside the installer itself. The scheduled runs do make
paid API requests with your configured providers.

For an immediate first batch, run `runMarketingAutomation()` once after installation.
After that Brad only drops reports in the input folder. Do not run benchmark functions here.

## Automatic behavior

Timer executions alternate between REPORTS and RESEARCH. They are separate executions, so
extraction and research do not share a single execution time budget. Each normally gets a
turn on alternating available ticks; overlapping executions are skipped and unfinished jobs
resume later. This is background polling, not an immediate folder-upload event.

Reports use the existing section checkpoints, retry limits, imports, and file-moving rules.
Temporary failures retry according to those rules. Exhausted retries, invalid credentials,
malformed reports, and insufficient permissions still require a fix; the scheduler does not
turn permanent failures into successes. Check `Marketing_Run_Log` for failures.

Research selects all resolved campaign contacts in `DJ_Actionable_Contacts`, including
older eligible campaign contacts in that database. It is not limited to the newest file or
positive feedback. The existing research priority rules put downloads and positive feedback
ahead of other contacts. The configured batch size controls each run, not the total cohort.
Already attempted contact/platform pairs are not automatically researched again on every tick.

The existing review decisions and profile verification remain intact. The same actionable
tab gains four columns:

- Research Status (per platform)
- Suggested Profiles (Unverified)
- Research Sources
- Research Updated At

The verified Social Accounts column stays separate from suggestions. Duplicate suggestions
for the same contact/platform/URL appear once in the display; raw evidence is retained.
An unresolved recipient without a Contact ID displays `IDENTITY_REVIEW_REQUIRED` and waits
for identity resolution. `NOT_FOUND`, `NEEDS_RESEARCH`, and `SOURCE_UNAVAILABLE` are outcomes,
not verified enrichment. Some contacts may have no discoverable public profile.

The scheduler does not implement automatic approval. After MA-06 approval and MA-05
verification, the next refresh includes the verified profile in the normal actionable view.
This provides automatic discovery and visible suggestions, not guaranteed verified details
for everyone and not automated outreach.

Use `stopMarketingAutomation()` to stop future scheduled work. It preserves jobs and data
and does not cancel an already-running execution. Reinstall to resume; do not delete leases
or job checkpoints. `MA_AUTOMATION_LAST_RUN` records the most recent batch in Script Properties.

## Live acceptance test before Wednesday

1. Start with one new real PDF and a workflow-test contact database. Record the report's
   recipient counts by section where available.
2. Install the scheduler; let it process without running the manual workers.
3. Check the extracted report against beginning/middle/end pages and each report section.
   An HTTP 200 or completed batch does not prove full extraction.
4. Confirm the PDF moved only after successful import; verify saved campaign history.
5. Wait for research turns. Confirm multiple contacts are processed without entering IDs.
6. Check profile suggestions against their source links; confirm uncertainty is visible and
   unverified suggestions are absent from verified channels.
7. Let additional timer turns run. Completed PDFs/searches must not repeat or duplicate history.
8. Drop a second report with at least one known contact. Confirm history is appended or held
   for identity review, not silently attached to the wrong person.
9. Stop the scheduler after the live test if leaving it unattended is not intended.

Local regression tests use mocked HTTP and spreadsheet data. They do not prove live Google
permissions, provider availability, extraction completeness, or research correctness.
