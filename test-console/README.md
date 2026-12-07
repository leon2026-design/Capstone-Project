# MOS development test console and worker

## Team source and current scope

This directory is the shared source for the MOS DEV console. It includes the
original offline foundation, the fixture-test bridge, and the one-document
Marketing controller. The older foundation-only setup below describes the
initial stage; it is not the deployment recipe for the complete controller.
Use [DOCUMENT_TEST.md](./DOCUMENT_TEST.md) for the document workflow.

| File | Responsibility |
| --- | --- |
| Index.html | UI, browser-side status, Start/Pause/Resume/Cancel and fixture buttons |
| Console.js | Web-app entry point, registry and offline demo |
| Config.js | DEV resource policy and configuration checks |
| Bridge.js | Fixture queue, dispatcher and result contract |
| DocumentRun.js | One-document extraction/research controller and usage receipts |
| DailyPickup.js | Daily PDF scan and background batch scheduling |
| ../scripts/mos-worker.cjs | Local Node worker for fixture suites only |

For UI work, branch from the latest shared code and edit these sources, not a
private deployment staging copy. Run the offline Marketing tests and the
mocked browser tests before opening a PR. No live Google or paid API execution
is required for these checks:

~~~powershell
node --test local-tests/*.cjs
cd mediabase-agent
npm run typecheck
npx playwright test tests/test-console-ui.spec.ts --workers=1 --retries=0 --reporter=line
~~~

The checked-in manifest is the restricted foundation/fixture profile. A full
one-document staging deployment also needs reviewed Sheets write and external
request scopes, the selected Marketing runtime files, and private DEV bindings
as described in DOCUMENT_TEST.md. Do not deploy this directory unchanged and
assume the document controller is configured. The existing private Configure.js,
resource IDs, OAuth files, API keys, deployment receipts and worker settings
are intentionally excluded from Git. Coordinate deployment with the DEV owner;
a source PR neither updates the deployed web app nor authorizes a paid run.
The one-document experiment requires separate explicit configuration and
operator consent and has no dollar cap. The console is a DEV tool; production
Mediabase submission and the cross-agent handoff remain unimplemented.


### Staging the existing DEV console on macOS

Keep the private flat clasp checkout at `~/AppsScript/mos-dev-live`. Edit shared
Marketing code at the repository root and console code in `test-console/`.
From the repository, preview the files that differ:

```sh
node scripts/stage-mos-console.cjs
```

Review unexpected differences before replacing local edits. Use
`node scripts/stage-mos-console.cjs --write` to copy the selected source files
into that checkout. The helper adds the timer scope to its existing DEV manifest
and preserves its private bindings. Run `clasp status` from the private checkout
and confirm the target before pushing or updating the existing web deployment.

For the real PDF workflow, follow **[DOCUMENT_TEST.md](DOCUMENT_TEST.md)**.
The primary Marketing document button uses Apps Script directly: low extraction,
medium research, five-contact batches, a single explicitly approved document,
and no dollar cap for this experiment. It does not need the local fixture worker.
The owner must configure the explicit document approval and publish the new version.

This package is the DEV Google Apps Script UI. Node/Playwright work executes in
`scripts/mos-worker.cjs`, using the existing `scripts/test-suite.cjs` runner.
Reuse the already created DEV project and folders; do not recreate any demos.

The secondary developer controls run **Marketing tests** and **Audio / Mediabase tests**
independently. Each supports quick/full mode. An optional combined check runs
both suites sequentially; it explicitly reports the missing cross-agent handoff.
Those secondary controls are fixture tests and mock submissions. They cannot
authorize paid extraction/research. Production writes, production submission and
rights registration remain disabled in all console paths.

## Job flow

1. The UI saves a fixed-schema request in the approved shared Bridge folder.
2. The local worker publishes a heartbeat in that folder.
3. UI polling assigns a job to one ready worker under the Apps Script lock.
4. The assigned worker journals RUNNING before executing a fixed test command.
5. Stage progress and a sanitized, job-bound result return to the shared folder.
6. The UI displays individual check counts, skips, failures and completion.

There is no arbitrary command dispatcher, localhost browser connection, paid
API, installed trigger or new hosted service. Queued jobs need the page open
for dispatch. An assigned job continues if the page closes. The development
computer must keep its worker running; team-owned hosting remains future work.

Drive list-then-write is not treated as an atomic claim. Only Apps Script assigns
an owner, under its script lock. Workers execute only their own DISPATCHED jobs.
RUNNING/stale jobs are never automatically reclaimed. Inspect an interrupted
job before making a new request; old request/result files are preserved.

## Existing project configuration

Keep the existing MOS development Script ID, original extraction/contact
bindings, MOS_APPROVED_DEV_RESOURCES and all four live/paid/production flags.
Do not copy a production clasp configuration, reset properties or rerun an E2E
configuration function. No model API key is needed for these tests.

Additional non-secret properties, installed by the private editor function
`mosConfigureTestBridge` after approval:

| Property | Value |
|---|---|
| MOS_TEST_BRIDGE_MODE | QUEUE (default DISABLED) |
| MOS_TEST_BRIDGE_FOLDER_ID | Existing reviewed MOS DEV Test Bridge folder ID |
| MOS_SHARED_PROJECT_FOLDER_ID | Explicitly approved DEV parent folder ID |
| MOS_TEST_BRIDGE_APPROVAL | JSON containing matching scriptId, folderId, parentId |

The Bridge folder must have the exact name **MOS DEV Test Bridge**, be directly
inside that approved parent, and differ from the original input/output/data
resources. Bindings fail closed if existing bridge properties conflict. The
initializer never overwrites existing values. The private configuration file
contains reviewed IDs; it must stay outside Git.

## Google permission and deployment

The original console used Drive read-only. Creating job files with DriveApp
requires `https://www.googleapis.com/auth/drive` (full Drive access), as documented
in Google's [DriveApp reference](https://developers.google.com/apps-script/reference/drive/drive-app).
That is broader OAuth permission than a single-folder grant; runtime guards
restrict this implementation to the approved Bridge folder. Obtain explicit
approval before deploying that manifest change. Google may require the DEV
owner to authorize it in the editor. Do not bypass organizational policy.

Use only the existing isolated private MOS staging folder. Before pushing:

- Inspect its `.clasp.json` and confirm the reviewed DEV Script ID.
- Re-read remote content and preserve any user edits; inspect `clasp status`.
- Back up the five original remote files privately.
- Stage Config.js, Console.js, Bridge.js, Index.html, appsscript.json and the
  private Configure.js. No other files, credentials or receipts are deployed.
- Preserve `webapp.executeAs=USER_DEPLOYING` and `webapp.access=MYSELF`.
- After permission approval, push, compare remote source against staging, then
  update the existing DEV deployment. Do not create another Apps Script project.

The DEV owner then runs `mosConfigureTestBridge` in the editor and authorizes
Drive access. Expected: `ok:true`, `code:DEV_TEST_BRIDGE_CONFIGURED`, all live,
paid and production flags still false. A parent mismatch or existing-binding
conflict causes no property writes. The function creates no folders or jobs.
Open the existing web app (new version) or its editor-only /dev test URL.

Do not push from the repository root: its original Marketing clasp binding is
separate. Root `.claspignore` excludes test-console. This task does not change
production deployment, triggers or private historical resources.

## Worker setup

Create a private JSON configuration outside Git using the reviewed IDs:

```json
{
  "environment": "DEV",
  "scriptId": "REVIEWED_DEV_SCRIPT_ID",
  "folderId": "REVIEWED_BRIDGE_FOLDER_ID",
  "parentId": "REVIEWED_DEV_PARENT_ID",
  "repoRoot": "ABSOLUTE_LOCAL_CHECKOUT_PATH",
  "authMode": "token-env"
}
```

For team-managed credentials, provide a short-lived Google OAuth token through
`MOS_GOOGLE_ACCESS_TOKEN` without putting it in commands, reports or Git.
For the current authorized development session only, `authMode:clasp-dev` with
an explicit absolute private `authFile` can reuse the existing local Google
login. That is a developer adapter, not a deployed dependency on a personal
account. Never copy OAuth files into the repository or Apps Script project.

From the reviewed checkout:

```powershell
node scripts/mos-worker.cjs --config C:\absolute\private\worker-config.json
```

The worker verifies the folder name, actual parent, write permission, DEV mode
and repository path before publishing a heartbeat. Keep it running while using
the UI. `--once` polls once; it is not an always-on worker. The worker accepts
only market/audio/integrated and quick/full. It never accepts a remote command,
script path, audio path or paid-research option. Credentials and inherited Node
test-harness options are removed from test subprocesses. A missing/zero-test
TAP report is an error rather than a successful empty run.

Each job keeps local receipts in ignored `.suite-results/bridge/<job UUID>`;
only a sanitized structured result is uploaded. Each run has a 30-minute child
process timeout. Repeated or ambiguous Drive creates are not blindly retried.
A failed start-journal write prevents execution. Unexpected test-runner errors
produce a safe failed report; uncertain result publication requires inspection,
not another execution of the same job. Tests and the MB-11 mock demo own and
close their services. The timeout stops the child process tree it started.

A local lock prevents a second worker in the same checkout. After a crash,
inspect `.suite-results/mos-worker.lock` and verify its PID is no longer running
before removing only that stale lock. Never clear queue files or historical
receipts to restart a worker. Old heartbeats become offline after 90 seconds.

## Console use

1. Start the worker, open the DEV UI, and confirm **DEV worker online**.
2. Choose quick/full and click the desired service button once.
3. Check QUEUED -> DISPATCHED -> RUNNING -> completion and each check's results.
4. Run the second service independently when desired.

Worker-offline requests remain queued; ten pending jobs is the limit. Expired,
malformed and unrelated files never execute. The UI shows recent valid jobs;
request expiry is 24 hours. Archive completed jobs/results/old heartbeats
manually after 100 files, retaining their evidence. No automatic deletion occurs.
Results are worker-reported test evidence, not independently attested release
approval. A partial combined result is expected while the cross-agent handoff
is unimplemented. Node TAP totals include legacy file-level tests; browser
executions and unique source cases are separate counts.

## Validation

Run `node --test local-tests/*.cjs` for existing Marketing, console and bridge
coverage. Bridge tests cover repeat RPCs, separate suites, exclusive assignment,
strict resource bounds, live blocking, contract validation, journal failure,
secret omission, no stale-job reclaim, and a real quick Marketing subprocess.
`mediabase-agent/tests/test-console-ui.spec.ts` covers both service buttons and
setup-disabled state across Chromium, Firefox and WebKit with mocked Google
calls. Local passing tests do not certify Google authorization or deployment;
verify the live private project separately.
