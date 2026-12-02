# Audio input to local form preview

Baseline: a7dfc588554f9b7495a7c3f58e87bf1d6c766586.

## Workflow

1. Run npm run audio:intake from mediabase-agent.
2. Open **Submitter setup** to save defaults for this browser. Then select or drop a folder and inspect it.
3. Choose Review & fill form beside a passing file.
4. Review prefilled metadata, supply required gaps and choose declarations explicitly.
5. Confirm the metadata and exact audio/version.
6. Click Fill local mock form.

The shared form-filling code fills the mock form within the audio page and
attaches the selected audio. A separate DOM read and file hash are checked
against the server-held reviewed snapshot.

Submit is disabled. The preview iframe disallows form submission, CSP blocks
form actions, and this server has no submission endpoint. The existing
SubmissionCoordinator.submit/processQueue methods are not called.

## Scope and limitations

- Original files are not opened for writing. Uploaded temporary files are
  removed before the response.
- The attachment is an unchanged, checked local copy. Tags are not rewritten.
  This is not an MB-11 sponsor-approved prepared artifact.
- Existing compatibility blockers and identity/version tag conflicts still
  block attachment. Explicit review does not bypass them.
- Full dates from explicit release-date tags may prefill. A year or recording
  date leaves the official release date blank for reviewed input.
- OpenAI research and Orchard import are not automatically invoked by this UI.
  No paid APIs, Google writes, production requests or submissions are introduced.
- Review is for local form preparation, not authorization to submit. Reviewer
  names are self-reported. Durable MB-08 audit-history integration is not included.
- Each file/byte identity has its own recording ID; ISRC reuse never merges files.
- Editing values invalidates the visible prepared form and confirmation boxes.
- Submitter name, company, phone, label, email, and reviewer can be explicitly
  saved as editable defaults. The local browser stores them for this intake
  address. Use **Clear saved defaults** to remove them on a shared computer.
  Per-record edits and declarations do not replace the saved defaults.
- JSON reports can contain the form snapshot and contact information.
  Store them privately and download results before leaving.
- Server snapshots are held in memory, capped at 100 and expire after 15 minutes,
  with idle cleanup within another minute. Shutdown clears them.
- Existing session limits apply to preparation transfers as well: 256 MiB per
  file, 1,000 processing operations and 8 GiB received audio. Restart and
  re-inspect for a new session when needed.
- Publisher/content-rating mappings, Tag Editor compatibility, live destination
  compatibility and production readiness remain unresolved sponsor work.

## Validation

Development validation passed TypeScript and 118 focused Chromium tests.
Run the focused tests on the Mac's Node 22.23.4 before accepting this branch.

The new suite covers MP3/WAV preservation, folder-to-form operation, explicit
review, hash failures, compatibility blockers, identity/version conflicts,
same-ISRC versions, field/file verification, edit invalidation and no submission.

Existing MB-10 regression tests intentionally exercise their separate local
mock submission server. This new UI does not submit.

Real sponsor-file and Mac-browser acceptance remain to be performed after
applying these changes. Nothing is committed, pushed or deployed by these blocks.
