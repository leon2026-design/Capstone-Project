# MOS FINAL

This folder contains the production Apps Script source for Reports and Contacts, Mediabase, and MLC Works. The team's private handoff document contains the links to the existing deployments and shared Google resources.

## Build and test

From the repository root, run `python mos-final/handoff/build_audio_installer.py` to build `mos-final/AudioInstaller.js` from the checked-in Mediabase helper. The generated file embeds the Windows and macOS ZIPs. Run `node mos-final/handoff/final-settings.test.cjs mos-final` for the settings and checkpoint tests. Mediabase tests run from `mediabase-agent`.

## Configure the existing production project

- Bind clasp to the existing MOS FINAL **script ID** in an ignored local `mos-final/.clasp.json`. Confirm that project ID before pushing. Create a numbered Apps Script version and update the existing web app to preserve its URL. The web app runs as the signed-in user.
- Set `FINAL_SCRIPT_ID` to the MOS FINAL script ID and `FINAL_ADMIN` to the account that controls pickup. Set `FINAL_BRAD_EMAIL` to the second authorized user's email when applicable. Grant those accounts the Google data access required by their workflows.
- In Settings, enter the four resources from the private handoff, verify them, and save the API key, pickup preference, and MLC defaults.

## Resume a paused DEV run

If the handoff already succeeded, continue from the current Reports state. To perform a pending handoff, first pause DEV, wait for its worker to finish, and turn off DEV pickup. Set `FINAL_DEV_SCRIPT_ID` in both projects to the DEV script ID. Add `handoff/ExportPausedCheckpoint.gs` to the DEV editor. Run the export there as an authorized operator and share the checkpoint and backups with the FINAL admin if necessary. Set `FINAL_CHECKPOINT_FILE` in FINAL to the exported file ID, then run the import from FINAL as its admin.

The editor can expose the private export and import functions through temporary top-level wrappers that call `exportPausedCheckpoint_()` and `importPausedCheckpoint_()` respectively. Remove the wrappers after use. Once the import log shows the restored run, compare its paused state and counts in FINAL to the export log. With DEV pickup still off, enable pickup and resume in FINAL. If validation fails, keep FINAL pickup off and inspect the execution log before proceeding.
