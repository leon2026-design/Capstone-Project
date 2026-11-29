# Mediabase Research and Inspection Validation

## Environment
macOS, Node 22.23.4, npm 10.9.9.
Branch: feature/mediabase-openai-live-inspection
Starting commit: 02a6f8c23fef52bcaa184e78987f06ca5d0cd131

## Mac validation results
- TypeScript: passed.
- Research tests: 100 passed (1.4s).
- Read-only inspector tests: 6 passed (1.6s).
- Audio, metadata contract, human review, persistence and MB-10 regressions:
  159 passed (16.7s).
- Total across these selected test runs: 265 passed.
- Research demo dry run: zero provider calls; recording unchanged and DRAFT.

Provider tests use mocked responses. Audio tests use synthetic fixtures.
These results do not establish live OpenAI accuracy or production readiness.

## Live read-only inspection
The standalone inspector successfully inspected:
https://www2.mediabase.com/mbapp/newmusicnotification

Observation timestamp: 2026-11-29T20:07:43.847Z.
All 23 mapped field groups were present; no unmapped input names.
No fields filled, audio selected, files uploaded or forms submitted.
JavaScript was disabled; seven stylesheet requests were blocked.

The comparison documents differences in field identifiers, declaration values
and defaults, validation attributes, character limits and file-input attributes.

The script-disabled observation reported noValidate=false. An earlier normal
browser observation reported true. Interactive validation and server acceptance
remain untested; neither observation establishes server validation behavior.

## Preserved boundaries
The existing source verifier, human approval workflow, audio preparation,
submission coordinator and MB-10 loopback-only submission guards were not changed.
The OpenAI adapter uses the existing research interface and proposal validation.
Gemini remains available through explicit provider selection.

## Remaining work and decisions
- Approved live OpenAI/Gemini accuracy, latency and API-cost comparison.
- Confirm a suitable model, source allowlist and bounded testing budget.
- Validate preparation using Brad's actual MP3/WAV files, preserving originals.
- Confirm destination audio formats, size limits and metadata/editor compatibility.
- Resolve outstanding MB-C1 sponsor decisions.
- Review findings with Leon before production integration.
- Production submission requires Brad's explicit authorization.

Historical full-suite output had four Firefox/WebKit MB-10 failures.
Those failures have not been investigated or declared resolved by these
selected Chromium checks.

No paid API testing, production submissions or main merges performed.
