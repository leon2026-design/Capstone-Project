# Mediabase OpenAI provider: phase 1

Baseline: supplied archive of commit 02a6f8c23fef52bcaa184e78987f06ca5d0cd131.

## Changes
- Added OpenAI Responses API research adapter using Node's existing fetch support.
  No added dependencies, hidden SDK retries, or automatic provider fallback.
- Extracted the existing task prompt and JSON schema to researchContract.ts.
  Existing Gemini exports remain compatible; source wording is provider-neutral.
- Added environment-configurable OpenAI/Gemini factory and wired the existing
  research demo to it. Default selection is OpenAI; dry-run remains offline.
- Retained the existing orchestrator, source verifier, proposal validation,
  human approvals, audio preparation, and MB-10 mock submission guards.
- Model-generated URLs and claims are not search grounding. Only sources from
  completed search tool output are supplied to the existing verifier.
- Fixed API endpoint, disabled redirects, bounded timeout/response bytes,
  output tokens and built-in tool calls. Safe error codes reuse existing retries.
- Explicit live-research opt-in is required in the new factory. This is an
  execution guard, not evidence that spending has been approved. The existing
  directly constructed Gemini adapter remains available for compatibility.

## Configuration (do not enable paid execution without approval)
MEDIABASE_RESEARCH_PROVIDER: openai (default) or gemini.
OPENAI_API_KEY: local secret; never commit or share in reports.
MEDIABASE_OPENAI_MODEL: required explicit model selection. No model is certified
or selected by this offline change. Confirm Responses web-search and structured
output compatibility, account access, and pricing before approved live testing.
MEDIABASE_OPENAI_TIMEOUT_MS: default 60000, permitted 1000-300000.
MEDIABASE_OPENAI_MAX_OUTPUT_TOKENS: default 8192, permitted 256-32768.
MEDIABASE_OPENAI_MAX_TOOL_CALLS: default 2, permitted 1-6.
MEDIABASE_APPROVED_SOURCES: retain existing operator-controlled source allowlist.
MEDIABASE_LIVE_RESEARCH_APPROVED: must be true for the configurable live factory;
leave unset until the project lead approves a bounded paid test.
Gemini retains its existing GEMINI_API_KEY and MEDIABASE_GEMINI_* settings.

Offline checks:
  npm run typecheck
  ./node_modules/.bin/playwright test tests/openai-research.spec.ts tests/live-research.spec.ts tests/metadata-research.spec.ts --project=chromium --workers=1 --reporter=line
  npm run research:demo

## Usage and evaluation limits
OpenAI input tokens map to promptTokens. Visible output tokens map to
candidatesTokens; reasoning tokens are tracked separately as thoughtsTokens.
Reasoning is already part of OpenAI output tokens and must not be billed twice.
searchQueries counts completed search actions, not a guaranteed billable query
count. Tool-use prompt tokens have no separate equivalent and are recorded as 0.
Missing usage remains unknown (null), not proof of a free request.

A total cost cannot be calculated reliably from the shared counters alone:
cached-input breakdown, model-specific rates and billable web-search details
must be collected in the approved benchmark. Do not treat tool-call caps as a
hard dollar budget. Failed/malformed responses can still incur charges.

Before final selection, use a sponsor-reviewed fixed cohort and compare both
providers on the same tasks and approved sources. Record exact model/settings,
correct/incorrect proposals, correctly unresolved cases, conflicts, source
verification rates, human corrections, per-task wall-clock latency (including
retries and verification), raw billing usage and dated rates. Agree a request
and spending limit first. No accuracy, live latency or cost comparison has run.

## Remaining scope
This phase does not inspect live Mediabase or certify production compatibility.
The public form URL is now confirmed; the separate inspector and observed
discrepancies are documented in MEDIABASE_LIVE_FORM_REVIEW.md. No file uploads, form submissions, or changes to
MB-10 production-destination blocks are included here. Server-side validation
cannot be fully confirmed from read-only DOM inspection.

Brad's original MP3/WAV files have not been validated by these mocked tests.
Read-only audit and separate preparation artifacts must preserve originals;
keep sponsor audio/evidence under TFB-147. MB-C1 sponsor mapping/editor and
submission decisions remain unresolved where previously documented.

Historical user-reported full run: 1019 passed, four Firefox/WebKit MB-10
failures. This is separate from new mocked provider results; causes unresolved.

## API references checked
https://developers.openai.com/api/docs/guides/tools-web-search
https://developers.openai.com/api/reference/resources/responses/methods/create
