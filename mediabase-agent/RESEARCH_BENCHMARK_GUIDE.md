# Metadata Research Benchmark Guide

## Purpose

This offline benchmark uses eight synthetic cases with fictional recordings
and simulated source evidence. It checks evidence verification, conflicting
information, unsupported claims, and preservation of human review.

It does not measure actual OpenAI or Gemini accuracy, latency, or API costs.
No live benchmarking mode is implemented.

## Scenarios

| Case | Scenario | Expected behavior |
| --- | --- | --- |
| B01 | Supported label | Propose the value with verified evidence |
| B02 | ISRC for the exact version | Propose that version's identifier |
| B03 | Supported full release date | Verify the date and propose it |
| B04 | Conflicting ISRCs | Leave the conflict for human review |
| B05 | Evidence describes another remix | Reject the unsupported match |
| B06 | Claimed quote is absent | Reject the evidence |
| B07 | Source host is not approved | Reject the source |
| B08 | Only a release year is known | Do not invent a month or day |

All proposals remain subject to human review.

## Run from mediabase-agent

Plan the cases without making requests:

```powershell
node --import tsx scripts/researchBenchmark.ts
```

Run simulated expected responses:

```powershell
node --import tsx scripts/researchBenchmark.ts --mode mock --profile expected --out-dir "$HOME\Mediabase-benchmarks"
```

Run deliberately unsupported responses:

```powershell
node --import tsx scripts/researchBenchmark.ts --mode mock --profile adversarial --out-dir "$HOME\Mediabase-benchmarks"
```

Each mock run saves JSON and CSV reports in a new directory.
Neither profile makes actual API calls or network requests.

## Results and interpretation

Windows validation:
- TypeScript check passed before the final test updates.
- Combined research and benchmark suite: 114 passed (2.5 seconds).
- Expected-response benchmark: 8/8 raw answers matched, 8/8 pipeline
  outcomes matched, and human review was preserved in all eight cases.

The adversarial profile deliberately supplies four unsupported answers.
Its intended result is 4/8 raw answers matching and 8/8 pipeline outcomes
matching because the verifier blocks the unsupported claims. Confirm the
latest saved report before describing that post-fix run as validated.

A blocked incorrect answer demonstrates a working safeguard; it does not
count as accurate provider research. Mock execution times do not measure
real model latency. Actual offline API cost is zero; unknown live usage
and cost remain null or blank in reports.

Reports include a cohort hash to identify the case set used for each run.

## Date-verification fix

The benchmark exposed a mismatch: submission dates use MM/DD/YYYY,
while the evidence verifier previously recognized only YYYY-MM-DD.

Verification now recognizes both formats and uses existing calendar
validation. Regression coverage checks invalid dates, leap years,
partial dates, and different dates. Evidence and human-review
requirements remain enforced.

Earlier 7/8 reports describe behavior before this fix and remain
historical evidence.

## Future live provider evaluation

Before evaluating actual OpenAI/Gemini research:
- Obtain Leon's approval for models, task counts, retries, search limits,
  and maximum spend.
- Prepare a separate reviewed cohort of real recordings with exact
  identity/version information and evidence-backed expected answers.
- Preserve approved source hosts, reference URLs, quotes, and dated
  source snapshots.
- Use the same frozen tasks and comparable settings for both providers.
- Add a separately reviewed, bounded live benchmark adapter.
- Record raw answers separately from independently verified proposals.
- Measure complete latency, provider usage, and dated API costs,
  including search charges where applicable.
- Keep credentials private and retain human approval requirements.
- Send findings and remaining sponsor decisions to Leon for review.

## Scope

This benchmark does not modify the interface, prepare sponsor audio,
approve recordings, or submit anything to production.

Historical Firefox/WebKit MB-10 failures remain separate from the
114-test research suite reported here.