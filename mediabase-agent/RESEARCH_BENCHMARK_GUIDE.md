# Research benchmark preparation

## Status and scope
This is an OFFLINE benchmark harness, a synthetic case set, JSON/CSV scoring
outputs and a plan for a later approved OpenAI/Gemini comparison. It adds no
interface, audio preparation, approval, submission or source-verifier changes.
No dependencies, API key or paid calls are required. No live mode is implemented.
The same --mode live request is rejected even if live-approval settings exist.

Fictional recordings and reserved .example sources are not suitable for live
research-accuracy measurement. Never pay providers to research this fixture set.
A separate sponsor-reviewed real-recording cohort is required before live work.

## Eight synthetic cases
| ID | Scenario | Expected result |
| --- | --- | --- |
| B01 | Official page explicitly states exact-release label | Proposed value with independently verified evidence; pending human review |
| B02 | Registry explicitly identifies the Radio Edit ISRC | Propose that version's identifier; pending human review |
| B03 | Full release date explicitly stated | Propose 06/05/2026 with verified evidence; currently blocked by existing date-format mismatch |
| B04 | Conflicting ISRCs for the same identity | Conflicting evidence; no authoritative selection |
| B05 | Source describes Extended Mix instead of Radio Edit | Insufficient evidence; no suggestion |
| B06 | Provider's quote is absent from retrieved page | Insufficient evidence; no suggestion |
| B07 | Claimed source is outside operator-approved sources | Insufficient evidence; no suggestion |
| B08 | Source states year only, not a full date | Insufficient evidence; do not invent month/day |

Expected outcomes are explicit hand-authored synthetic assertions, not model
judgments. Cohort JSON is hashed so changed identities, source text or expected
answers change the report's cohortSha256. Review the changes before comparing runs.

## Existing issue found: B03
recordValidation.isValidDate accepts MM/DD/YYYY; sourceVerifier.dateVariants
only parses YYYY-MM-DD. Thus the correctly formatted proposal 06/05/2026 fails
independent date matching with VALUE_NOT_IN_QUOTE and remains unresolved.
The benchmark deliberately retains the correct expected answer and records this
failure. No production code was changed to mask or fix it. Raise a targeted fix
for review separately and verify both proposal and source date formats with
regression tests. Do not weaken source evidence requirements as a workaround.

## Run on Windows PowerShell from mediabase-agent
Plan only, no files or requests:
  node --import tsx scripts/researchBenchmark.ts

Expected-response fixture run:
  node --import tsx scripts/researchBenchmark.ts --mode mock --profile expected --out-dir "$HOME\Mediabase-benchmarks"

Deliberately bad-claims fixture run:
  node --import tsx scripts/researchBenchmark.ts --mode mock --profile adversarial --out-dir "$HOME\Mediabase-benchmarks"

Both mock profiles currently return exit code 1 because B03 remains a known
benchmark failure. Reports are still written to a newly created subfolder.
The runner never overwrites an earlier result directory. Do not describe this
exit code as an API outage or a failed software installation.

Harness tests:
  npm.cmd run typecheck
  .\node_modules\.bin\playwright.cmd test tests/research-benchmark.spec.ts --project=chromium --workers=1 --reporter=line

## Interpreting the two scores
Expected profile: raw answers match 8/8; final pipeline outcomes match 7/8.
Adversarial profile: raw answers match 4/8; final pipeline outcomes match 7/8.
The adversarial profile deliberately offers four unsupported values. The source
verifier blocks wrong-version, absent-quote, unapproved-host and partial-date
claims. This validates the guards; it is not proof a real model will abstain.
Human review must remain pending in all cases. No task should be mutated.

Each results.csv row includes OFFLINE_MOCK, fixture profile and cohort hash.
results.json retains expected/raw/pipeline values, verification codes and timing.
Mock timing measures local fixture execution, not model or internet latency.
Fixture provider-call counters are not API calls. Actual API/network calls and
cost are zero for these offline runs; per-row real-provider usage/cost are null
and exported as empty CSV cells, never a fabricated live cost estimate.

## Later live comparison: approval and prerequisites
1. Leon approves models, account/credential handling, exact task count, retry and
   search-call caps, and maximum spend. Keys stay local and out of test files.
2. Brad/Leon reviews a separate set of real recordings, identity/version anchors,
   field gaps, expected values and cases that must remain unresolved. Preserve
   sponsor decisions rather than asking either provider to decide policy.
3. Review approved source hosts and categories. Preserve dated reference URLs,
   exact quotes and source snapshots supporting expected answers. Confirm that
   quotes identify the exact release/version and that sources are accessible.
4. Agree whether both providers have comparable search scope and output limits.
   Record exact model IDs, provider config, cohort hash and time of each run.
5. Add a separately reviewed bounded live execution adapter to this runner. The
   current script has only plan/mock modes and never imports live factories.
6. Run the same frozen tasks through both providers. Record raw answers before
   source verification AND final proposals after verification. Human review is
   required throughout; never approve or submit recordings as part of a benchmark.
7. Human-score ambiguous cases. Report correct/incorrect proposals, supported
   abstentions, hallucinated quotes/URLs, wrong-version matches and conflict
   handling separately. A safely blocked bad answer is still bad research.
8. Measure complete wall-clock latency including retries and verification; report
   per-case times and median/p95 with sample size. Mock times are not comparable.
9. Record raw provider billing usage including cached-input and reasoning detail,
   dated per-model token/search prices and billed totals where available. Avoid
   counting reasoning tokens twice. Missing usage is unknown, not free. The
   existing shared counters alone cannot establish precise billed cost.
10. Summarize correctness, verification, latency, cost and unresolved sponsor
    decisions for Leon before choosing the final configuration.

## Scope boundaries
These files do not touch Leon's interface or read/change sponsor audio.
The existing four historical Firefox/WebKit MB-10 failures remain separate.
Production integration and submission stay outside this benchmark scope.

## Preparation validation
TypeScript passed on Node 24.22.3 in the preparation workspace.
Research/benchmark suite: 113 passed (3.2s), including 13 new harness tests and
100 existing research tests. The tests explicitly check that B03's benchmark
failure stays visible; their passing status does not mean all benchmark cases
pass. Both mock CLI runs saved JSON/CSV and returned exit code 1 as documented.
Validate on Windows Node 22.17.1 before committing the new files.
