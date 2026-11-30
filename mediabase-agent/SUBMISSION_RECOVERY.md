# Journaled submission recovery

This extends the existing MB-10 coordinator and append-only signed ledger.
Destinations remain loopback-only. It does not implement production Mediabase,
execute research, change reviewer decisions or alter audio.

| Failure | Recorded behavior | Retry / queue behavior |
|---|---|---|
| Recognized browser closure, protocol/connection error or timeout before send | `RETRYABLE_FAILURE`, `BROWSER_PREPARATION_FAILED`, `networkRequestSent:false` | Persist event, back off, revalidate approved metadata/audio and use a fresh page |
| Browser recovery exhausted | `PREFLIGHT_FAILED`, `BROWSER_RETRIES_EXHAUSTED` | No upload; continue to next recording |
| Typed form, file, declaration or network-policy mismatch | Existing `PREFLIGHT_MISMATCH` with typed failures | No automatic retry; continue with next recording |
| Explicit temporary response confirming nothing stored | Existing transport retry journal | Same bounded attempt budget; revalidate before retry |
| Browser exception after submission may have started | `OUTCOME_UNKNOWN`, `BROWSER_SUBMISSION_INTERRUPTED` | No blind retry; next record continues; reconcile receipt first |
| Unexpected receipt-lookup failure after send | Unknown state and finished unknown attempt event | No resend; receipt reconciliation remains available after restart |
| Browser cleanup failure | `BROWSER_CLEANUP_FAILED` warning and append-only status history | Preserve outcome and verified receipt; never re-upload just to retry cleanup |
| Other unexpected operational error | `UNEXPECTED_SUBMISSION_ERROR`; preserve a confirmed or unknown outcome when applicable | No speculative retry of unknown programming/validation errors; next recording continues |
| Journal cannot be written / integrity failure | Return existing ledger error | Fail closed for this record; no retry or send without a durable journal |

Default `maxAttempts` remains **3 total attempts per submit call**, shared by
pre-send browser recovery and existing transport retries. Backoff remains
**250 ms, then 1,000 ms**. Explicit manual calls can make a later bounded attempt;
there is no background trigger or unbounded retry loop. These are attempt bounds,
not an overall wall-clock limit on an operator-supplied browser factory.

Every retry re-reads the existing approval, metadata, selected audio and required
prepared artifact. A changed fingerprint or stale approval stops recovery.
Retries do not create an approval, change source data or bypass DOM preflight.

A durable `STARTED` event precedes any possible submit click. Failure after that
point is conservatively treated as a possible send even if the click may not
have reached the server. `coordinator.reconcile(recordingId)` verifies the
receipt using the existing stable submission ID, fields digest and audio hash:

- Verified receipt: mark submitted; future calls report already submitted.
- No receipt: retain existing explicit resubmission workflow; no automatic send.
- Mismatch/unavailable receipt: keep blocked for review/reconciliation.

The existing `processQueue` entry point returns a per-record outcome and keeps
iterating. Inspect `coordinator.status(recordingId)` for `statusHistory`,
`attempts`, `warnings` and `exceptions`; the durable ledger survives restart.
`attempts` in the returned submit outcome counts possible network attempts,
which can be fewer than page preparation attempts. Metrics additionally record
`browserRetries` and `browserCleanupFailures`.

The caller still owns browser lifecycle and supplies `openPage`. Recovery asks
that factory for a fresh page; it cannot relaunch a caller-owned dead browser
unless the factory supports doing so. Cleanup never closes unrelated shared
contexts. Test-runner teardown failures remain visible; application recovery
does not swallow Playwright fixture errors or establish an upstream browser fix.

## Regression evidence

`tests/mb10-submission.spec.ts` adds nine injected-failure cases: opening
recovery, exhaustion with queue continuation, form timeout, changed audio before
retry, cleanup failure, exception after actual upload, unexpected pre-send error,
journal outage and receipt-lookup exception. JSON-backed cases verify persisted
history and restart behavior. Existing preflight, duplicate, approval,
interrupted submission and receipt tests remain in force. These tests use only
fictional audio and the loopback mock; they do not establish production behavior.

Verified November 30, 2026, before publication:

- TypeScript check passed.
- Submission suite: 38 unique cases, 114 executions passed across Chromium,
  Firefox and WebKit; 0 failed, 0 skipped; retries disabled.
- Complete Mediabase suite: 350 unique cases; 1,047 executions passed, 0 failed,
  3 scheduled executions skipped (the same Windows symlink test in three projects).
- Marketing regression: 199 TAP entries passed, 0 failed, 0 skipped.
- Whitespace validation passed. Private execution receipts are kept outside Git.

## Separate limitations

The existing real MP3 year-frame compatibility guard is unchanged. Files with
unsupported/duplicate mapped tags remain blocked. This development integration
does not certify those files, Tag Editor compatibility or real Mediabase.
