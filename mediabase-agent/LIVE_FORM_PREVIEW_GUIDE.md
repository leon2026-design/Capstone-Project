# Reviewed audio in the live Mediabase form

## Prepare the local helper

Install Node.js 22 or later and put the release files in a folder you can keep.
Run the setup command from its `mediabase-agent` directory. It installs the
locked dependencies and Chromium, then opens a temporary, local-only instance
to verify the intake page. Preparation needs internet access for downloads.

Windows PowerShell:

```powershell
.\scripts\install-audio-intake-startup.ps1 -PrepareOnly
```

macOS Terminal:

```sh
sh scripts/install-audio-intake-startup.sh --prepare-only
```

Preparation leaves no service running and registers no login item. Run it in
the release folder with its own dependencies. After setup, `npm run audio:check`
repeats the offline check on a temporary port.

## Enable audio intake at sign-in

Once the release is approved, run the same installer without the preparation-only
option. It starts Audio Intake and configures it to launch at sign-in for the
current user. Use **Mediabase** from the MOS sidebar on the same computer. The
MOS console already links to `http://127.0.0.1:4318/`.

Windows PowerShell:

```powershell
.\scripts\install-audio-intake-startup.ps1
```

The log is in `%LOCALAPPDATA%\MOS\audio-intake.log`. To disable automatic startup,
remove **MOS Audio Intake** from `shell:startup` and sign out.

macOS Terminal:

```sh
sh scripts/install-audio-intake-startup.sh
```

The log is in `~/Library/Logs/MOS/audio-intake.log`. To remove the login agent,
close any open Mediabase review window, unload it with
`launchctl bootout "gui/$(id -u)/org.musicoperationssuite.audio-intake"`, and remove
`~/Library/LaunchAgents/org.musicoperationssuite.audio-intake.plist`.

Run the installer again after moving the release folder, then sign out and back
in to use the new path. If the helper was started manually, close it before
enabling sign-in startup so the installer can check the newly configured helper.
The local installer needs no MOS credentials and does not depend on the MLC setup.

## Start manually for a development test

Open a terminal in `mediabase-agent`. On macOS or Linux, run:

    MEDIABASE_LIVE_FORM_PREVIEW=true npm run audio:intake

In PowerShell, set the variable with `$env:MEDIABASE_LIVE_FORM_PREVIEW = 'true'`
and then run `npm run audio:intake`.

The feature is off when that variable is absent. Existing mock filling remains available.

## Send a reviewed release

Choose **Continue to live Mediabase submission** after reviewing one recording.
Confirm the filename. MOS rechecks the audio and fills the official website in
a separate Chromium window. This window runs Mediabase's scripts and gives
the website access to the reviewed details and file. Inspect the fields and
select **Submit** on Mediabase when ready. Keep the window open through the
upload and save the site's response. If the response is unclear, check the
submission with Mediabase before sending the recording again. Close the window
before opening another recording. Under **Submission history** in Audio Intake,
check the attempt time and record the outcome and any confirmation reference
after checking Mediabase. An upload attempt alone leaves the outcome unknown.
The history stays on this computer.

## Preview without sending

1. Inspect a file or nested folder.
2. Review a passing file and explicitly confirm metadata, declarations and exact audio.
3. Select **Preview locally**.
4. Confirm the exact recording, then click **Preview on live Mediabase with audio**.
5. In the separate browser window, compare the filled text and declarations and
   check the selected filename and recording year. Close the window when finished.

Chromium must be installed:

    ./node_modules/.bin/playwright install chromium

The adapter loads only the exact public form and same-origin passive assets under
the unchanged read-only inspector policy. Redirects are rejected. Site JavaScript
and service workers are disabled. Before any values are filled, a second guard
blocks every subsequent network request. The agent selects the reviewed copy
in the site's actual audio input and independently confirms the filename, size,
and SHA-256 from the browser's file picker. The audio remains on this computer.
Controls and links are locked. The window closes after ten minutes, on server
shutdown, or when another live preview replaces it. The temporary audio copy
is removed when the window closes.

Only an unexpired server-held snapshot with successful local verification can be
used. The endpoint requires a snapshot ID, explicit consent, and audio bytes
that match the server-held reviewed hash. The frontend cannot supply replacement
fields or a destination URL. Explicit yes/no declarations map to true/false.
Remember Me stays false. Changed controls and declared length limits stop preview
without truncation. Failure responses do not contain reviewed values or contacts.

The preview verifies form readback and the attached bytes. It leaves site scripts
disabled, so Mediabase server acceptance, upload restrictions and receipts are
unverified.
It does not invoke OpenAI, Google writes, tag rewriting, or submission coordination.
Existing MB-10 guards and the read-only inspector remain unchanged.
The review UI and in-memory snapshots are not a durable production approval system.

The fixture tests use synthetic data. The public form can also be previewed with
fictional values and a generated audio fixture without transmitting the audio.

## Responsive preview display

The separate browser uses its native resizable viewport. The original live form
node and its controls are retained inside a local responsive shell. The preview
omits surrounding branding and partner graphics, uses two columns on wide screens
and one on narrow screens, and folds encoding guidelines into a disclosure.
This formatting exists only in the local browser; it does not change Mediabase's
website. Values, field names, locking and request guards remain unchanged.
