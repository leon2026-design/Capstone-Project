# Repeatable Music Operations validation

## Start here

This local runner reuses the existing Marketing regressions, Playwright tests,
MB-11 demo, local mock server and audio parsers. It does not deploy Apps Script,
read Script Properties, load credential files, install triggers, contact a paid
provider or submit to production. Child processes receive an environment with
credential variables and NODE_OPTIONS removed. Real research is deliberately
separate and blocked by this runner, including `--live-research`.

From this checkout in VS Code / PowerShell, with Node 22 or newer:

```powershell
Push-Location mediabase-agent
npm ci --ignore-scripts
npx playwright install chromium firefox webkit
Pop-Location

# Independent choices; quick uses fixed fixtures and Chromium.
node scripts/test-suite.cjs market --mode quick
node scripts/test-suite.cjs audio --mode quick
node scripts/test-suite.cjs integrated --mode quick

# Full market = every existing local CJS regression.
# Full audio = typecheck, every Playwright case in all three configured browsers,
# and the MB-11 synthetic audio/approval/mock-submission demonstration.
node scripts/test-suite.cjs market --mode full
node scripts/test-suite.cjs audio --mode full
node scripts/test-suite.cjs integrated --mode full

# Optional: explicitly selected development sample; original is opened read-only.
node scripts/test-suite.cjs audio --mode quick --audio 'C:\absolute\sample.mp3'
```

No browser installation is performed automatically. Missing executables are
environment failures, not passing tests. The browser tests are headless. Do not
point these commands at production or substitute an external destination.

`integrated` runs both independent validation suites. The report explicitly
marks `market-to-audio` as `NOT_IMPLEMENTED`; it is not a simulated cross-agent
handoff or an end-to-end suite spanning Drive, Marketing and Mediabase.

Receipts are saved in a new ignored `.suite-results/run-*` directory each time,
including stdout/stderr logs, `result.json`, and a schema-version-1
`console-result.json` adapter compatible with the console's result envelope.
`--output C:\absolute\private-output` selects a different receipt root. Never
commit private diagnostics. The Apps Script console has not been changed or
deployed: it has no Node runner, live dispatch or report-import interface yet.

Exit code **0** = selected checks passed, **1** = an automated check failed,
**2** = invalid/disabled request or partial validation (blocked real sample or
missing cross-agent connection). Read individual checks and `decisions`;
`PARTIAL` does not mean the fixture assertions failed. A fixture-only audio pass
still explicitly records that real-file testing was not run.

Node TAP counts include legacy assertion scripts as file-level tests. Do not
relabel these as a precise count of unique requirements. Playwright reports
distinct source cases separately from non-skipped browser executions; three
browsers do not create three unique cases. Retries are disabled to expose
failures. An existing Windows symlink test may skip when the OS denies creating
the symlink; this is a validation gap, not a pass.

## What is tested

| Area | Existing implementation and reused evidence | Limits |
|---|---|---|
| Market ingestion | `MarketingIntegration.test.cjs`, `ParserAutomaticIntegration.test.cjs`, `MA04.test.cjs`: fixture PDF sections, mappings, campaign history, saved in-memory sheets, checkpoints, failures and archive retries | Simulated Drive, Sheets and model responses; not evidence of live PDF recall |
| Duplicate reports | Marketing integration tests rerun both the same file and identical bytes uploaded under another ID; contacts, history and report-tab counts must not increase | Does not resolve existing real-report extraction consistency/coverage questions |
| DJ identity, aliases, profiles | `DJIdentityResolver.test.cjs`, `DJDiscovery.test.cjs`, `DJEnrichmentOpenAI.test.cjs`, `DJSocialProfileStore.test.cjs`; full mode includes job/review/merge/recovery tests | Explicit alias quotes and affiliations support hypotheses; names/URLs alone do not establish ownership. No measured live accuracy claim |
| Recommendations | Actual `generateRecommendations` and `writeRecommendationOutput`; regression assertions exercise scores, exclusions, confidence, output order and saved contact fields | Pure deterministic rules and fixture station inputs; no automatic report-to-release/station-input adapter established |
| Audio | Existing MP3/WAV preparation, naming, tag read-back, encoded payload/decoded audio preservation, conflicts and unsupported formats | Fixture technical contract deliberately differs from strict sponsor contract |
| Approval and mock submission | `mb10-submission.spec.ts`, `wav-preparation.spec.ts`, `mb11Demo.ts`: reviewed fixture records, explicit fixture approvals, stale/tampered artifacts, upload hash/receipts, rerun deduplication | Mock server binds loopback; a mock receipt is not a production confirmation or sponsor approval |
| Local real sample | `sampleRoundtrip.ts` reads metadata and retains existing tags in a temporary output, checks MPEG/PCM and decoded audio/format, independent metadata extraction and original SHA-256 | No missing values guessed, no real approval/submission. Tag incompatibilities return BLOCKED and preserve the source |

For MP3, the reused decoder check confirms successful decoding and equal sample
count, sample rate and channel count; it does not independently hash decoded
sample arrays. Exact encoded MPEG-byte equality is the preservation assertion.
For WAV, PCM-byte and format equality are checked directly.

The MB-11 demo starts its own mock and browser, checks two successful fixture
uploads and three intended blocked records, restarts the coordinator from
persisted fixture state and reruns the queue. It closes its browser/server and
removes its own temporary directory even if browser launch fails. The new
`suite-runner.spec.ts` verifies successful fixture roundtrips, duplicate-tag
blocking, and that a failed browser startup exits without a leaked server.
Existing tests manage their own mock servers. The runner does not close or
reuse unrelated developer services. Force-killing the runner cannot guarantee
cleanup; use normal completion so finally blocks execute.

## Environment and PR #35 audit — November 30, 2026

The following records the initial inspection. Subsequently #36 and #35 were
merged into main; #35 includes journaled, bounded browser recovery (`8b24f1f`).
This branch now integrates that main state. See `WORKFLOW_TEST_RESULTS.md` and
`mediabase-agent/SUBMISSION_RECOVERY.md` for later validation. Historical
browser failures remain documented; production compatibility is not established.

- Starting checkout: `feature/mos-test-console`, `ab69bff`; existing console files
  and private clasp configuration were uncommitted. They were preserved.
- Review checkout: isolated `codex/repeatable-suite-tests`, based on PR tip
  `4f893ab3c3c865ad1ff139b952da74b5949c39d1`. No branch switch or merge in the
  original checkout. Runner changes were validated before committing; see Git
  history for subsequent publication.
- PR #35 is open, targets `main` (`6a703ae4` at inspection), and is not merged.
  There are 39 changed files against that target. Compared with the development
  baseline `ab69bff`, 29 files differ, all under `mediabase-agent`.
- Against `main`, it also introduces substantial MA-06 changes in
  `DJEnrichment.js`, `DJEnrichmentLive.js`, `DJEnrichmentOpenAIProvider.js`,
  `DJIdentityResolver.js` and their tests. Review the full PR, not just MB-11.
  Existing documented 80 Chromium passes were on macOS; fresh Windows results
  must retain the skipped symlink check. No PR-triggered Actions runs were
  returned by the GitHub connector for this tip; that limited query is not
  proof that every CI system has never run it.
- The deployed DEV console was previously shown ready with all configuration
  checks passing and its offline demo complete. Local source confirms the
  Marketing, Mediabase and rights entries remain disabled. No fresh remote
  source/Google-resource verification or deployment was performed here.

MA-06 currently uses cleaned-name/alias query variants, source-page inspection,
separate competing identity hypotheses and bounded partial-discovery
checkpoints. Candidate discovery is distinct from human verification and
publication. Alias rules are conservative and include language/pattern limits;
fixture coverage does not settle the meeting's real-world alias failures.
Defaults in `DJEnrichmentLive.js` are 3 contacts and 210 seconds per invocation;
the OpenAI provider defaults reasoning effort to low and tracks usage.
Multi-run completion time is not the same as single-run latency. The reported
15–20 minutes has not been remeasured by these offline checks.

`MarketingAgent.js` retains manual `runMarketingAgent()` and an opt-in
`installMarketingAgentTrigger()` five-minute polling installer. This is polling,
not an immediate Drive upload event. No trigger was installed. A Brad-facing
manual button and resource-scoped operational deployment remain separate work;
the current console only has readiness/offline-demo buttons.

Scoring uses five explicit factors (weights 40/25/15/10/10), normalizes over
assessed weights, excludes incompatible station formats and requires evidence
notes for engagement/relationship inputs. A source URL is a reference, not
verification; confidence is capped at Medium. `RecommendationDatasetTests.js`
is an existing Google Sheet-driven output test, not the missing production
release-selection adapter, and can overwrite Station_Recommendations; it was
not executed here. Geography and weight policy still need sponsor validation.

Recommendation: review as a development integration, not production readiness.
Do not merge automatically. Resolve or explicitly track the real-file blocker,
platform skip, MA-06 alias/accuracy validation and sponsor compatibility gaps.
The isolated runner is additive work; it is not already in PR #35.

## Shared team operation

Designated Capstone folder:
[team Drive](https://drive.google.com/drive/folders/1BftOTozd7roO6yfqeN99G3031kVDXWEL).
This task did not create/move/share files or verify that folder's access list.
Local samples and scratch paths are development inputs only; they are not
deployed configuration. Do not copy a personal clasp identity or local path
into an operational workflow.

Until a shared Drive worker/adapter is implemented, the repeatable team process
is: put the authorized original in a team-accessible input area, download a
development copy, run the checks, review the local receipts for private data,
then manually upload the approved receipt bundle to that shared folder. Retain
the original and give prepared copies separate identities. No automatic Drive
upload is implemented or claimed by this runner.

The next operational adapter should resolve Drive file IDs from a shared
intake manifest, download immutable working copies to a Node worker, upload
prepared outputs/manifests/receipts to the same shared project, and retain
source checksums, reviewer decisions and duplicate keys. Marketing remains
Apps Script; audio remains Node. A simple human-reviewed handoff manifest and
result adapter can connect them without a rewrite. Hosting/account ownership
and permissions need explicit approval before deploying that adapter.

## Three workstreams and next changes

1. **Audio/Mediabase first:** use the runner, diagnose duplicate ID3 frames on
   Brad's supplied MP3 without clearing tags or changing the original. Gather
   exact Tag Editor/version and compatibility evidence. Then test reviewed
   real metadata preparation under the strict sponsor contract. Keep
   production integration separate from mock success. Brad's earlier guidance
   (named versions generally have separate ISRCs with exceptions, individual
   submissions, email error notices) is workflow input, not proof of a
   destination API/receipt/correction contract. Confirmation matching,
   corrections, version exceptions and retry policy remain decisions.
2. **Market analysis:** prioritize live report completeness and aliases before
   provider-cost optimization. Reconcile extracted rows/fields against the
   actual PDF; benchmark a fixed, reviewed identity cohort; inspect evidence
   and verified publication. Keep paid live evaluation outside this runner
   with explicit budget, credentials, source receipts and approval. Resolve the
   release/station input adapter and scoring policy before claiming a unified
   recommendation pipeline. Reuse timer/manual entry points when a guarded
   shared-Drive deployment is approved.
3. **BMI/MLC preparation:** no implementation or production submission here.
   Prioritize new MLC works; existing-song claims are a separate quarterly
   secondary workflow. Proposed modules: shared intake -> template-aware
   validator -> separate work/output-row ready counts -> Brad-authorized
   immutable dated batch -> actual-template `.xlsx` export -> fresh intake.
   The recorded MLC bulk page specifies 300 output rows, not 300 works; count
   expanded rows before freezing and split batches if needed. Actual template
   columns, supported split rules and BMI requirements are pending and must
   not be invented. Preserve batch IDs, content hashes, source references and
   reviewer authorization; prepared, approved, submitted, accepted and conflict
   are distinct statuses. A future submission component consumes a frozen
   approved batch; export is never a submission receipt. Never infer rights
   from an unclaimed percentage or automatically submit existing-song claims.

Useful validation improvements above do not depend on the rights templates.
No new service, production integration, automatic outreach or paid experiment
is authorized by this document.
