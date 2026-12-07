# Local Audio / Mediabase Intake

## Start

From mediabase-agent with Node 22 or newer and dependencies installed:

    npm run audio:intake

Leave the terminal running and open http://127.0.0.1:4318/ on the same
computer. Choose files, choose a folder, or drop a folder onto the page.
Nested MP3, WAV and WAVE files are included. Choose folder is the fallback
when folder dropping is unsupported.

Selection alone does not send files for processing.
Click Inspect selected audio to begin.

Stop after current file prevents starting the next file. The current
operation finishes. Download reports before closing the page or selecting
another folder. Ctrl+C stops the service after current processing and cleanup.

## Open Mediabase from MOS

Start the helper once per computer session. On Windows the existing
[sign-in installer](LIVE_FORM_PREVIEW_GUIDE.md) can do this automatically.
For manual startup on Mac or Windows, leave the terminal running.
Reports, MLC Works and the other console views work without this helper.

Open **Mediabase** in the console sidebar or **Choose audio** on Overview.
The console checks the local service once per click. If the browser blocks
the check, verify the [local service](http://127.0.0.1:4318/ready) and use
**Open Mediabase directly**. A 404 on that check can mean an older helper
is running. Finish any inspection and save results before restarting it.

Both the console and the helper must be updated for the full sidebar.
The console passes its return address in a URL fragment. Audio and filenames
stay local. Opening the helper without a console address still allows intake,
but cannot provide links to individual console views.

For a local demo, run `node scripts/preview-mos-console.cjs` from the repository
root in a second terminal and visit [Overview](http://127.0.0.1:4319/).
The preview simulates Apps Script responses. The helper processes real local files.

## Results

PASSED means the existing-tag technical roundtrip passed.
It does not mean metadata is complete, approved or ready for submission.

The browser reads selected bytes without writing to original files.
The server verifies the received size and SHA-256, then processes a
private temporary copy using the existing sampleRoundtrip implementation.

Checks include supported tag equality, MPEG/PCM payload preservation,
MP3 decoding or WAV sample format, and temporary-source hash preservation.
The independent metadata reader must also parse the rewritten copy.
This is not proof of complete compatibility with every editor or tag mapping.

Reports explicitly state originalDiskFilesRehashed: false.
The browser supplies File bytes, not a trusted original disk path.
The tool therefore does not claim to reopen and independently rehash
the original file at its original path.

Readable metadata is displayed even when the technical roundtrip is blocked.
Duplicate frames, unsupported formats and conflicts are not silently removed.
Title-derived versions are labeled as hints, not approved values.
No missing sponsor metadata is invented.

Temporary input and roundtrip copies are deleted.
This version does not provide reviewed tag editing or final audio export.
A failed or blocked file does not stop subsequent files.

## Limits and handling

- Local listener: 127.0.0.1:4318 only.
- Exact Host/Origin checks and a random session token protect processing.
- No API endpoint accepts an arbitrary original disk path.
- Up to 1,000 audio files and 8 GiB per service session.
- Browser traversal stops at 10,000 entries and 30 folder levels.
- Individual files over 256 MiB or empty files are blocked.
- Processing is sequential; each subprocess has a 120-second time limit.
- The subprocess uses a 512 MiB JavaScript heap limit.
- Credentials and inherited Node test options are stripped from subprocesses.
- Ordinary errors and subprocess timeouts clean up temporary copies.
- An abrupt process or machine termination may leave temporary files.
  Inspect those manually; no startup sweep deletes historical material.
- File names and metadata are rendered as text.
- CSV formula prefixes are escaped.
- Reports contain relative names and metadata. Keep them private and outside Git.
- No Google, Dropbox, paid research, approval or production submission occurs.

## Checks

From mediabase-agent:

    npm run typecheck

    ./node_modules/.bin/playwright test tests/audio-intake-review.spec.ts tests/audio-intake.spec.ts tests/test-console-ui.spec.ts --project=chromium --workers=1 --retries=0 --reporter=line

The focused suite now contains 36 tests including review-summary and existing console UI coverage.

Preparation-workspace results:
- TypeScript passed.
- Focused intake and console tests: 26 passed.
- Marketing suite: 272 passed.
- Full Mediabase Chromium suite: 412 passed, one existing test failed
  because the sandbox blocked the Unix socket used by a tsx CLI helper.
- Browser checks used a workspace-only Chromium 158 executable override.
  No browser binary or override configuration is included in these changes.
- Synthetic MP3/WAV inputs were used. Actual sponsor-file and Mac validation
  must be recorded separately.
- No commit, push or Google deployment was performed in preparation.

Run and record the Mac results before committing this implementation.

## Advisory review summary

The audio page now shows:
- Possible MP3/WAV copies of the same recording.
- Shared ISRCs that need identity, version or duration review.
- Conflicts between embedded version/title information and filename hints.
- Missing or unreadable artist, title and ISRC information.
- Technical compatibility blockers grouped by reason.

A possible format pair requires a shared valid embedded ISRC, agreeing
artist/title and available version hints, and known durations within two
seconds. The two-second tolerance follows the existing audio-matching
conflict threshold; it does not establish identical recordings.

No files are merged, deleted, selected, corrected or approved automatically.
The ISRC assignment is not independently verified. Technical blockers remain
visible even for possible pairs. Missing values are never copied between files.

The review summary is included in downloaded JSON. CSV remains a per-file
report. Version clues are advisory, including parenthetical names ending in
Radio; they do not alter the backend's reviewed-version rules.

Preparation checks: TypeScript passed and 36 focused tests passed.
Run the same checks on the Mac before committing.
