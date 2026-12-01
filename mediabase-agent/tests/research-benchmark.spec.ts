import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { normalizePhrase, valueAppears } from "../src/research/sourceVerifier";
import { validateBenchmarkCohort, cohortHash, runOfflineBenchmark, benchmarkCsv,
  scoreBenchmarkCase, makeBenchmarkTask } from "../src/research/researchBenchmark";
import type { MetadataResearchResponse } from "../src/metadata/metadataResearch";
import type { ResearchTaskResult } from "../src/research/researchOrchestrator";
const load = () => validateBenchmarkCohort(JSON.parse(readFileSync("fixtures/research-benchmark/cases.json", "utf8")));

test("verified proposals remain pending human review", async () => {
  const cohort = load(); const before = JSON.stringify(cohort);
  const result = await runOfflineBenchmark(cohort, "expected");
  expect(result.summary).toEqual({ cases: 8, rawAnswersMatchingExpected: 8,
    pipelineOutcomesMatchingExpected: 8, evidenceChecksPassed: 8, humanReviewPreserved: 8, tasksUnchanged: true });
  expect(result.actualApiCalls).toBe(0); expect(result.actualNetworkRequests).toBe(0);
  expect(result.realProvider).toBeNull(); expect(JSON.stringify(cohort)).toBe(before);
});
test("four deliberately bad answers fail provider scoring while the verifier safely blocks them", async () => {
  const result = await runOfflineBenchmark(load(), "adversarial");
  expect(result.summary.rawAnswersMatchingExpected).toBe(4);
  expect(result.summary.pipelineOutcomesMatchingExpected).toBe(8);
  for (const id of ["B05", "B06", "B07", "B08"]) {
    const row = result.rows.find(r => r.caseId === id)!;
    expect(row.rawAnswerMatchesExpected).toBe(false);
    expect(row.pipelineValue).toBeNull(); expect(row.humanReviewPreserved).toBe(true);
  }
  expect(result.rows.find(r => r.caseId === "B05")?.verificationStatuses).toContain("IDENTITY_NOT_FOUND");
  expect(result.rows.find(r => r.caseId === "B06")?.verificationStatuses).toContain("QUOTE_NOT_FOUND");
  expect(result.rows.find(r => r.caseId === "B07")?.verificationStatuses).toContain("SOURCE_NOT_APPROVED");
});
test("conflicting identifiers remain unresolved and never become an authoritative selection", async () => {
  const result = await runOfflineBenchmark(load(), "expected");
  const row = result.rows.find(r => r.caseId === "B04")!;
  expect(row.pipelineOutcome).toBe("CONFLICTING_EVIDENCE"); expect(row.pipelineValue).toBeNull();
  const cohort = load(); expect(makeBenchmarkTask(cohort, cohort.cases[3]).conflictRequiresHumanResolution).toBe(true);
});
test("cohort hash changes when expected answers or source snapshots change", () => {
  const cohort = load(); const original = cohortHash(cohort);
  cohort.cases[0].pageText += " Changed evidence.";
  expect(cohortHash(cohort)).not.toBe(original);
});
for (const alteration of ["duplicate", "source", "outcome", "field"]) {
  test(`rejects invalid cohort ${alteration}`, () => {
    const cohort = load();
    if (alteration === "duplicate") cohort.cases[1].id = cohort.cases[0].id;
    if (alteration === "source") cohort.cases[0].url = "https://actual-service.com/source";
    if (alteration === "outcome") cohort.cases[0].expectedValue = null;
    if (alteration === "field") (cohort.cases[0] as any).field = "approvalStatus";
    expect(() => validateBenchmarkCohort(cohort)).toThrow();
  });
}
test("matching a raw value is not sufficient without verification and human review", () => {
  const cohort = load(); const item = cohort.cases[0];
  const raw = { outcome: item.expectedOutcome, suggestedValue: item.expectedValue } as MetadataResearchResponse;
  const result = { proposal: { outcome: item.expectedOutcome, suggestedValue: item.expectedValue,
    evidence: [], reviewStatus: "APPROVED", requiresHumanReview: false, agentMayResolve: true } } as unknown as ResearchTaskResult;
  const score = scoreBenchmarkCase(item, raw, result);
  expect(score.rawAnswerMatchesExpected).toBe(true);
  expect(score.evidenceRequirementPassed).toBe(false); expect(score.humanReviewPreserved).toBe(false);
});
test("CSV retains fixture identity and unknown live API costs as empty cells", async () => {
  const result = await runOfflineBenchmark(load(), "expected");
  const csv = benchmarkCsv(result);
  expect(csv.split("\n").filter(Boolean)).toHaveLength(9);
  expect(csv).toContain('"OFFLINE_MOCK","expected"');
  expect(csv).toContain(result.cohortSha256);
  expect(result.rows.every(r => r.estimatedApiCostUsd === null && r.providerUsage === null)).toBe(true);
});
test("CLI rejects live mode even when credentials and the approval setting are present", () => {
  const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/researchBenchmark.ts", "--mode", "live"], {
    encoding: "utf8", env: { ...process.env, OPENAI_API_KEY: "fictional-test-key", GEMINI_API_KEY: "fictional-test-key",
      MEDIABASE_LIVE_RESEARCH_APPROVED: "true" }
  });
  expect(result.status).toBe(2); expect(result.stderr).toContain("Live API benchmarking is not implemented");
  expect(result.stderr).not.toContain("fictional-test-key");
});
test("default CLI mode only plans cases and reports zero API calls", () => {
  const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/researchBenchmark.ts"], { encoding: "utf8" });
  expect(result.status).toBe(0);
  const plan = JSON.parse(result.stdout);
  expect(plan.executionKind).toBe("OFFLINE_PLAN"); expect(plan.cases).toHaveLength(8);
  expect(plan.actualApiCalls).toBe(0); expect(plan.liveBenchmarkReady).toBe(false);
});


test("valid submission-format date passes evidence verification", async () => {
  const result = await runOfflineBenchmark(load(), "expected");
  const row = result.rows.find(r => r.caseId === "B03")!;

  expect(row.expectedValue).toBe("06/05/2026");
  expect(row.rawAnswerMatchesExpected).toBe(true);
  expect(row.pipelineOutcomeMatchesExpected).toBe(true);
  expect(row.verificationStatuses).not.toContain("VALUE_NOT_IN_QUOTE");
  expect(row.pipelineValue).toBe("06/05/2026");
  expect(row.humanReviewPreserved).toBe(true);
});

test("date evidence supports both formats and rejects invalid or different dates", () => {
  for (const field of ["officialReleaseDate", "albumReleaseDate"] as const) {
    for (const value of ["06/05/2026", "2026-06-05"]) {
      for (const text of [
        "Released June 5, 2026",
        "Released 5 June 2026",
        "Released 2026-06-05",
        "Released 06/05/2026"
      ]) {
        expect(valueAppears(field, value, normalizePhrase(text))).toBe(true);
      }

      for (const text of [
        "Released in 2026",
        "Released June 2026",
        "Released June 6, 2026",
        "Released 05/06/2026"
      ]) {
        expect(valueAppears(field, value, normalizePhrase(text))).toBe(false);
      }
    }

    for (const invalid of [
      "02/29/2026",
      "2026-02-29",
      "04/31/2026",
      "2026-13-05",
      "06/05/0000"
    ]) {
      expect(valueAppears(field, invalid, normalizePhrase(invalid))).toBe(false);
    }

    expect(
      valueAppears(field, "02/29/2024", normalizePhrase("February 29, 2024"))
    ).toBe(true);
  }
});
