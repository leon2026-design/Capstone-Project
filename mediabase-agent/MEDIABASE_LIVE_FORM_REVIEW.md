# Mediabase public form compatibility review

Observed November 29, 2026 through a read-only cloud-browser DOM inspection.
Target confirmed by Daniel:
https://www2.mediabase.com/mbapp/newmusicnotification

No fields were filled, audio selected, upload initiated, validation action
triggered, or submission made. This is a markup observation, not an acceptance
test. No production adapter or production-submit capability was added.

## Observed live form
- Form ID: app-frm-new-music-notification.
- Action: /mbapp/NewMusicNotification; POST; multipart/form-data; novalidate.
- One hidden request-verification field is present. Its value was not collected.
- Five visibly starred text fields: Name, Email, Exact Artist, Exact Title,
  Official Release Date. Their inputs declare data-val-required rather than
  native required attributes. Email also declares data-val-email.
- Remember Me and four declaration groups declare required selection on their
  first radio. Each group initially selects No, encoded as false; Yes is true.
  These defaults are not evidence of a reviewed sponsor answer.
- The file input is AudioFile, without multiple or accept attributes. Visible
  text says one audio file per submission. No file-size limit, codec, tag version
  or accepted MP3/WAV policy was established from this DOM.
- No visible Genre input was found. This does not make genre optional in the
  sponsor metadata contract or establish whether destination ingestion reads it
  from audio. Publisher/content rating mappings remain unresolved.

## Field mapping and declared length limits
These are observed client declarations, not exercised server-side limits.

| Live input name | Existing mock name | Declared maximum characters |
| --- | --- | --- |
| Name | submitterName | Not declared |
| Company | company | Not declared |
| Phone | phone | Not declared |
| Email | email | Not declared |
| RememberMe | rememberInformation | Not applicable |
| ExactArtist | artist | 100 |
| FeaturedArtist | featuredArtist | 100 |
| LabelListing | label | 50 |
| ExactTitle | title | 100 |
| MixVersion | version | 100 |
| OfficialReleaseDate | officialReleaseDate | Not declared |
| TrackIsrc | isrc | 20 |
| CdTitle | albumTitle | 100 |
| CdUpc | albumUPC | 20 |
| AlbumReleaseDate | albumReleaseDate | Not declared |
| HasAIContent | generativeAiAudioDeclaration | Not applicable |
| IsIndependentLabel | independentLabelDeclaration | Not applicable |
| IsChristmasOrHanukah | christmasHanukkahDeclaration | Not applicable |
| HasCanadianContent | canadianContentDeclaration | Not applicable |
| ArtistWebUrl | artistWebsite | 75 |
| AdditionalComments | comments | Not declared |
| HideUntil | hideUntil | Not declared |
| AudioFile | audioFile | Not declared |

## Differences from the existing mock
1. Live field names/IDs and form ID differ. The mock uses associated label
   elements; none were present inside the observed live form. The mock adapter's
   label selectors and mock counters must not be assumed compatible with live.
2. Four mock declaration groups use yes/no and begin unanswered. Live uses
   true/false and defaults to No. Future production mapping must use explicit
   reviewed answers and must not treat the page defaults as approvals.
3. Mock uses native required/email/url semantics; live uses text inputs with
   unobtrusive validation declarations and novalidate. Validation triggers,
   invalid-input messages, normalization and server responses remain untested.
4. Mock upload input has accept=audio/*; live has no accept attribute. Neither
   proves WAV/MP3, size, bit depth, codec, tag or filename acceptance.
5. Live declares field-length limits absent from corresponding mock controls.
   Proposed production preflight needs explicit destination constraints without
   silently truncating reviewed titles, versions, artists or identifiers.
6. Live has a request-verification field and a production action. Mock receipt,
   ledger, reconciliation and positive-confirmation behavior cannot be inferred
   from this form. Do not reuse mock receipt assumptions for production.

## Separate inspector delivered
src/browser/mediabaseReadOnlyInspection.ts
scripts/inspectMediabaseReadOnly.ts
playwright.readonly.config.ts and inspection-tests/readonly-inspection.spec.ts

The script uses a fresh unauthenticated context, JavaScript disabled and service
workers blocked. Request routing permits only GET of the exact public form and
same-origin passive assets; scripts, XHR/fetch, other origins, other document
paths and non-GET requests are blocked. No upload/fill/submit operation exists
in the live script. It snapshots declared constraints and compares them against
the local mock in a second script-disabled page. Hidden values and entered text
are excluded. JSON evidence is written to a fresh local temporary directory.

This intentionally does not run site validation scripts. It cannot establish
interactive behavior or server acceptance. Do not relax its guard to probe
validation by uploading/submitting. Any further active testing needs a separately
reviewed scope.

Run offline inspector tests:
  ./node_modules/.bin/playwright test --config=playwright.readonly.config.ts

Optional read-only public inspection:
  node --import tsx scripts/inspectMediabaseReadOnly.ts --inspect-public-form

If a login, challenge or access denial appears, stop and document the blocker.
Do not add automated sign-in, bypasses or uploads to this script.

## Remaining sponsor decisions
- MP3/WAV destination acceptance, maximum size, codec/sample/bit requirements,
  filenames and editor/tag compatibility.
- Approved publisher, clean/explicit and artist/remixer encodings.
- Authoritative ISRC handling and same-ISRC/different-version review.
- Per-recording confirmation, unknown outcomes, duplicate handling, and correction
  or replacement before/after acceptance.
- Any future email access, sender/correlation rules and retention authorization.
- Actual sponsor audio validation remains under TFB-147; originals preserved.
- A production adapter and controlled submission need separate review and
  Brad's explicit authorization. The MB-10 guards remain unchanged.

## Follow-up: successful Mac inspector execution
Daniel ran the standalone read-only inspector successfully on November 29, 2026.
Observation timestamp: 2026-11-29T20:07:43.847Z.
All 23 mapped field groups were present, with no unmapped input names.
No fields were filled, audio selected, files uploaded or forms submitted.
Seven stylesheet requests were blocked by the restricted network policy.

Clarification to the earlier form observation: noValidate was false with
JavaScript disabled, whereas the earlier normal-browser DOM reported true.
Record both observation conditions; interactive and server validation remain
unverified. MP3/WAV acceptance and upload-size limits are still unknown.

## Live pre-submit DOM smoke check

The separate `smokeMediabasePreSubmit.ts` command loads the public form with a
single exact GET and rejects redirects and every additional browser request.
It sets fixed fictional text and radio values in a disposable page and verifies
them against the actual controls. The audio picker stays empty and the browser
closes after the check. No sponsor metadata, audio, account, or browser session
is supplied. From `mediabase-agent`:

```sh
node --import tsx scripts/smokeMediabasePreSubmit.ts --check-public-form
```

On December 2, 2026 at 6:10 p.m. Eastern, the public form returned HTTP 200.
All 17 mapped text controls, the Remember Me group and four declaration groups
matched their expected values. The guard permitted one GET and blocked 17 other
requests. Observed write attempts, selected audio files and submit events were
all zero. This check confirms field mapping and value readback with site scripts
disabled. Interactive validation, uploads, receipts and server acceptance
remain untested.

In the local audio intake, **Preview on live Mediabase** applies the same check
to the current recording after local form verification. The guarded Chromium
window displays the reviewed metadata in the public form. The reviewer name
stays in the local approval record. Close the window when the visual check is
finished. If Playwright Chromium is missing, run `npx playwright install chromium`
from `mediabase-agent` before starting the intake.
