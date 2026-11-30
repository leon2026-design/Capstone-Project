# Validation receipt — November 30, 2026

## Recovery integration update

This branch now includes PR #35 merge `00a65e0`, with recovery fix `8b24f1f`.
Recognized pre-send browser failures are journaled and retried within the existing
three-attempt default budget, with approval/audio revalidated before retry.
Exhaustion and other per-record errors do not stop the queue. Cleanup errors
are journaled; possible sends require receipt reconciliation and are never
blindly resent. Journal-write failures fail closed. See
`mediabase-agent/SUBMISSION_RECOVERY.md` for the nine injected-failure cases
and their validation. This is application recovery, not an upstream Firefox fix.

The original results below are retained as historical evidence. They do not
describe the latest recovery implementation. Real-file year-tag compatibility
remains a separate blocked follow-up; no production behavior is certified.

Final combined validation (source merge `db83974`, before documentation-only updates):

| Check | Result |
|---|---|
| Marketing full | 206 passed, 0 failed, 0 skipped |
| TypeScript | Passed |
| Complete Mediabase, Chromium / Firefox / WebKit | 353 unique cases; 1,056 non-skipped executions passed, 0 failed; 3 scheduled Windows symlink skips |
| Mock preparation, approval, receipt and duplicate-prevention demo | Passed |

Private receipt: `.suite-results/run-xAEV5w/result.json`. These counts already
include the nine new recovery cases; do not add their focused executions to
unique coverage. All checks passed with retries disabled. The runner's overall
`PARTIAL` status is expected: `market-to-audio` remains `NOT_IMPLEMENTED`, and
real-sample/production compatibility was not executed. No paid APIs or Google
resource writes occurred. A development merge does not enable those operations.

## Initial validation before recovery

Implementation checkout: `codex/repeatable-suite-tests`, based on PR #35 tip
`4f893ab3c3c865ad1ff139b952da74b5949c39d1`. Validation was performed before
committing; see Git history for subsequent publication.
All research providers were fixtures/mocks. Browser submission used the
loopback mock. There were no paid calls, production submissions, Google
resource changes, deployments or installed triggers.

| Check | Result at initial validation | Evidence (local ignored receipts) |
|---|---|---|
| Market quick | 95 passed, 0 failed, 0 skipped | `.suite-results/run-aRRVTD/result.json` |
| Market full | 206 passed, 0 failed, 0 skipped | `.suite-results/run-8oCRfv/result.json` |
| Audio typecheck | Passed | Same full receipt and `.suite-results/run-CAYtk2/audio-typecheck.log` |
| Audio quick, Chromium | 83 unique cases; 82 executions passed, 0 failed, 1 skipped | `.suite-results/run-CAYtk2/result.json` |
| Audio full, Chromium/Firefox/WebKit | 344 unique cases; 1,029 non-skipped executions: 1,023 passed, 6 failed; 3 scheduled executions skipped | `.suite-results/run-8oCRfv/result.json` and `audio-regression.log` |
| MB-11 fixture demo | Passed; two mock receipts; second queue run did not resubmit; originals unchanged | Full and quick `audio-mock-demo.log` |
| Supplied real MP3 | BLOCKED: duplicate mapped year frames; source SHA-256 unchanged | `.suite-results/run-8oCRfv/real-audio-roundtrip.log` |
| Affected-case diagnostic, serial Chromium/Firefox | 6 unique cases / 12 executions; 8 passed, 4 failed, 0 skipped | `.suite-results/affected-cases.json` |
| Live research option | Rejected before dispatch with `LIVE_RESEARCH_DISABLED` | Manual CLI rejection; no paid execution |
| Syntax / whitespace | `node --check scripts/test-suite.cjs` and `git diff --check` passed | Local command execution |

Counts are **per run**, not additive coverage totals. New runner and scoring
tests are already included in the full Marketing count. New roundtrip/cleanup
fixtures are already included in the audio counts. Node TAP includes several
legacy scripts as file tests rather than counting their individual assertions.
The 3 full-suite skips are the same Windows symlink test in three projects.
They are not failures and not passes.

## Findings requiring follow-up

### Automated failures / runtime compatibility

The repeat full run failed five Firefox context teardown operations with:

```text
browserContext.close: Protocol error (Browser.removeBrowserContext):
can't access property "_maybeDontRestoreTabs", this[#windows][aWindow.__SSi] is undefined
```

Affected source cases:

- `audio-matching.spec.ts:188`: ambiguous files require human selection.
- `audio-matching.spec.ts:342`: prepare matched recording without uploading.
- `audio-matching.spec.ts:364`: stale match must not hide new ambiguity.
- `mb10-submission.spec.ts:622`: reject non-loopback page requests.
- `mb10-submission.spec.ts:639`: mock form sends at most once.

The sixth failure was an actual assertion in
`mb10-submission.spec.ts:359`, destination-validation failure must not stop the
next queued job. Chromium returned `PREFLIGHT_FAILED, NOT_IMPORTED, FAILED`
instead of `FAILED, NOT_IMPORTED, SUBMITTED`. The diagnostic rerun passed that
case in Chromium but failed it in Firefox with
`PREFLIGHT_FAILED, NOT_IMPORTED, NEEDS_ATTENTION`. Three Firefox teardown
failures also recurred in the serial diagnostic.

A preceding full run (`run-mPwWnn`) passed all 1,029 executable browser entries,
with 3 skips and 205 Marketing entries before the final adapter fixture was
added. It does **not** cancel the repeat failure. Retries were disabled and no
tests were removed or softened. The evidence establishes repeatability gaps,
not their root cause. Investigate the Firefox runtime/teardown and capture the
queue's specific preflight failure codes before calling this a stable merge.
The independent quick Chromium run subsequently passed all 82 executable cases.

### Real-file implementation compatibility

The supplied MP3 has ID3v2.4 with both `TDRC` and `TYER` frames. Both map to
`year`; the existing `audioId3.ts` parser raises `DUPLICATE_ID3_FRAME` before
writing a prepared output. Original bytes remained unchanged. There is no
claim that a real prepared artifact passed preservation or submission.

Next small audio task: inspect those values read-only, establish whether they
agree and define a reviewed year-frame compatibility rule, retaining conflict
blocking and unknown-frame/artwork/audio preservation. Do not clear all tags,
silently select one value, or modify the original. This is an implementation
compatibility task, separate from Brad's policy decisions.

### Sponsor decisions and unimplemented connections

Still pending: exact Tag Editor/version, publisher mapping, rating encoding,
actual destination acceptance/confirmation/correction behavior, shared Drive
worker/account approval, and rights templates. These are not failed assertions.
The console-to-Node reporting interface, operational shared Drive audio adapter
and market-to-audio handoff remain unimplemented. Full integrated results
explicitly retain `market-to-audio: NOT_IMPLEMENTED`.

Do not recommend merging PR #35 as production-ready. Its existing passing
synthetic evidence remains useful, but a passing quick mode does not erase
cross-browser failures or certify sponsor files.

## Changed files

- `.gitignore`: exclude local receipts.
- `scripts/test-suite.cjs`: independent market/audio/integrated choices,
  quick/full modes, fixed commands, credential-free child environment,
  structured counts/logs, explicit live blocking and console result adapter.
- `local-tests/WorkflowRunner.test.cjs`: CLI/safety/counting/adapter fixtures.
- `local-tests/RecommendationAssertions.test.cjs`: assertions around the
  existing deterministic scoring example.
- `mediabase-agent/scripts/sampleRoundtrip.ts`: source-preserving local sample
  adapter; no invented metadata or real approval.
- `mediabase-agent/tests/suite-runner.spec.ts`: MP3/WAV fixture roundtrip,
  duplicate-tag blocking and browser-startup cleanup regression.
- `mediabase-agent/scripts/mb11Demo.ts`: cleanup even if browser launch fails.
- `WORKFLOW_TESTING.md`, `WORKFLOW_TEST_RESULTS.md`: procedures, evidence,
  architecture boundaries and remaining decisions.

No application algorithms, production bindings, dependency versions,
historical environments or existing console work were changed. No commit,
push or merge was performed during the validation recorded above.
