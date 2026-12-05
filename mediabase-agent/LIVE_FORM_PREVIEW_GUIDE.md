# Reviewed audio to actual Mediabase text preview

Run from mediabase-agent:

    MEDIABASE_LIVE_FORM_PREVIEW=true npm run audio:intake

The feature is off when that variable is absent. Existing mock filling remains available.

1. Inspect a file or nested folder.
2. Review a passing file and explicitly confirm metadata, declarations and exact audio.
3. Fill and verify the local mock form.
4. Check the separate live-text-preview confirmation and click Open live text preview.
5. Review the separate browser window. Stop the server with Ctrl+C when finished.

Chromium must be installed:

    ./node_modules/.bin/playwright install chromium

The adapter loads only the exact public form and same-origin passive assets under
the unchanged read-only inspector policy. Redirects are rejected. Site JavaScript
and service workers are disabled. Before any values are filled, a second guard
blocks every subsequent network request. Audio is never attached to the live page.
Controls and links are locked. The window closes after ten minutes, on server
shutdown, or when another live preview replaces it.

Only an unexpired server-held snapshot with successful local verification can be
used. The endpoint accepts a snapshot ID and explicit consent, not replacement
fields or a destination URL. Explicit yes/no declarations map to true/false.
Remember Me stays false. Changed controls and declared length limits stop preview
without truncation. Failure responses do not contain reviewed values or contacts.

This is not a production submission adapter. It does not validate site scripts,
server acceptance, upload restrictions, receipts, or production readiness.
It does not invoke OpenAI, Google writes, tag rewriting, or submission coordination.
Existing MB-10 guards and the read-only inspector remain unchanged.
The review UI and in-memory snapshots are not a durable production approval system.

The new tests use synthetic data and do not fill the actual website.
Real Mac browser acceptance and the complete repository regression run remain
necessary before acceptance. Passing local tests does not prove live acceptance.

## Responsive preview display

The separate browser uses its native resizable viewport. The original live form
node and its controls are retained inside a local responsive shell. The preview
omits surrounding branding and partner graphics, uses two columns on wide screens
and one on narrow screens, and folds encoding guidelines into a disclosure.
This formatting exists only in the local browser; it does not change Mediabase's
website. Values, field names, locking and request guards remain unchanged.
