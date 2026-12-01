/** Offline benchmark preparation only. No live-provider imports or API calls. */
import { readFile, mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { validateBenchmarkCohort, cohortHash, makeBenchmarkTask, runOfflineBenchmark,
  benchmarkCsv, type FixtureProfile } from "../src/research/researchBenchmark";

async function main() {
  const options: Record<string, string> = {};
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 2) {
    if (!["--mode", "--profile", "--out-dir"].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith("--") || options[args[i]] !== undefined) {
      throw new Error("Invalid benchmark arguments.");
    }
    options[args[i]] = args[i + 1];
  }
  const mode = options["--mode"] ?? "plan";
  if (!["plan", "mock"].includes(mode)) {
    console.error("Only --mode plan or --mode mock is available. Live API benchmarking is not implemented or authorized by this runner.");
    process.exitCode = 2; return;
  }
  const profile = options["--profile"] ?? "expected";
  if (!["expected", "adversarial"].includes(profile)) throw new Error("Invalid fixture profile.");
  const cohort = validateBenchmarkCohort(JSON.parse(await readFile(join(__dirname, "../fixtures/research-benchmark/cases.json"), "utf8")));
  if (mode === "plan") {
    console.log(JSON.stringify({ executionKind: "OFFLINE_PLAN", cohortId: cohort.cohortId,
      cohortSha256: cohortHash(cohort), actualApiCalls: 0, liveBenchmarkReady: false,
      cases: cohort.cases.map(item => ({ id: item.id, description: item.description,
        expectedOutcome: item.expectedOutcome, expectedValue: item.expectedValue, task: makeBenchmarkTask(cohort, item) })) }, null, 2));
    return;
  }
  const report = await runOfflineBenchmark(cohort, profile as FixtureProfile);
  const parent = options["--out-dir"] ? resolve(options["--out-dir"]) : tmpdir();
  await mkdir(parent, { recursive: true });
  const folder = await mkdtemp(join(parent, "mediabase-benchmark-"));
  await writeFile(join(folder, "results.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  await writeFile(join(folder, "results.csv"), benchmarkCsv(report), { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ executionKind: report.executionKind, fixtureProfile: profile,
    summary: report.summary, actualApiCalls: 0, actualNetworkRequests: 0,
    jsonReport: join(folder, "results.json"), csvReport: join(folder, "results.csv"), warning: report.warning }, null, 2));
  if (!report.rows.every(row => row.pipelineOutcomeMatchesExpected && row.evidenceRequirementPassed && row.humanReviewPreserved && row.taskUnchanged)) process.exitCode = 1;
}
main().catch(() => {
  console.error("Offline benchmark failed. Check the arguments, synthetic fixture file and output-directory permissions. No live provider is used by this runner.");
  process.exitCode = 1;
});
