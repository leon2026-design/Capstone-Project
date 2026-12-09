import { test, expect, type Browser } from '@playwright/test';
import { createLiveFormPreview, fillLiveTextPreview, type LivePreviewAudio, type LivePreviewResult } from '../src/browser/mediabaseLivePreview';
import { permitsInspectionRequest, MEDIABASE_INSPECTION_URL } from '../src/browser/mediabaseReadOnlyInspection';
import { expectedFormState } from '../src/submission/formPreflight';
import { startAudioIntake } from '../src/browser/audioIntakeServer';
import { buildMp3 } from './support/audioFixtures';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';

const record = { submitterName: 'Fictional reviewer', company: '', phone: '',
  email: 'fiction@example.test', artist: 'Fictional Artist', title: 'Fictional Song',
  isrc: 'USAAA2600001', officialReleaseDate: '12/04/2026',
  generativeAiAudioDeclaration: 'yes', independentLabelDeclaration: 'no',
  christmasHanukkahDeclaration: 'no', canadianContentDeclaration: 'yes',
  rememberInformation: false } as const;
const plan = () => expectedFormState({ ...record, recordingId: 'TEST', approvalStatus: 'APPROVED' }, null, 'test-only');
// Independent synthetic live-name fixture. No sponsor data or network requests.
const textNames = ['Name', 'Company', 'Phone', 'Email', 'ExactArtist', 'FeaturedArtist',
  'ExactTitle', 'MixVersion', 'TrackIsrc', 'LabelListing', 'OfficialReleaseDate',
  'CdTitle', 'CdUpc', 'AlbumReleaseDate', 'ArtistWebUrl', 'AdditionalComments', 'HideUntil'];
const radioNames = ['RememberMe', 'HasAIContent', 'IsIndependentLabel', 'IsChristmasOrHanukah', 'HasCanadianContent'];
function markup() {
  return '<form id="app-frm-new-music-notification" action="/must-never-submit" method="post">' +
    textNames.map(name => `<input name="${name}">`).join('') +
    radioNames.map(name => `<input type="radio" name="${name}" value="false" checked><input type="radio" name="${name}" value="true">`).join('') +
    '<input type="hidden" name="__RequestVerificationToken" value="synthetic"><input type="file" name="AudioFile"><button type="submit">Submit</button></form>';
}

test('live-name mapping fills and verifies text and explicit declarations, with no audio', async ({ page }) => {
  await page.setContent(markup());
  const result = await fillLiveTextPreview(page, plan());
  expect(result).toEqual({ status: 'LIVE_TEXT_PREVIEW_VERIFIED', textFieldsChecked: 17,
    radioGroupsChecked: 5, audioFilesAttached: 0, readyForSubmission: false });
  await expect(page.locator('[name="Name"]')).toHaveValue(record.submitterName);
  await expect(page.locator('[name="ExactTitle"]')).toHaveValue(record.title);
  await expect(page.locator('[name="HasAIContent"][value="true"]')).toBeChecked();
  await expect(page.locator('[name="RememberMe"][value="false"]')).toBeChecked();
  expect(await page.locator('input[type=file]').evaluate((el: HTMLInputElement) => el.files?.length)).toBe(0);
  await expect(page.getByRole('button', { name: 'Submit' })).toBeDisabled();
  expect(await page.locator('form').getAttribute('action')).toBeNull();
  expect(await page.locator('input:not(:disabled)').count()).toBe(0);
});

test('original layout retains the surrounding page and reviewed date with submission disabled', async ({ page }) => {
  await page.setContent('<header>Mediabase</header>' + markup());
  await fillLiveTextPreview(page, plan(), true);
  await expect(page.locator('header')).toHaveText('Mediabase');
  await expect(page.locator('[name=OfficialReleaseDate]')).toHaveValue(record.officialReleaseDate);
  await expect(page.getByRole('button', { name: 'Submit' })).toBeDisabled();
});

for (const issue of ['missing', 'length', 'radio', 'extra', 'file']) {
  test(`contract failure ${issue} stops before filling`, async ({ page }) => {
    await page.setContent(markup());
    await page.evaluate(issue => {
      if (issue === 'missing') document.querySelector('[name=ExactTitle]')!.remove();
      if (issue === 'length') document.querySelector('[name=ExactArtist]')!.setAttribute('data-val-length-max', '3');
      if (issue === 'radio') document.querySelector('[name=HasAIContent]')!.setAttribute('value', 'no');
      if (issue === 'extra') document.querySelector('form')!.insertAdjacentHTML('beforeend', '<input name="UnknownField">');
      if (issue === 'file') document.querySelector('[name=AudioFile]')!.setAttribute('multiple', '');
    }, issue);
    await expect(fillLiveTextPreview(page, plan())).rejects.toThrow(/LIVE_/);
    await expect(page.locator('[name=Name]')).toHaveValue('');
  });
}

test('unanswered declarations and remember-me opt-in are never accepted', async ({ page }) => {
  await page.setContent(markup());
  const p = plan(); p.radios.generativeAiAudioDeclaration = null;
  await expect(fillLiveTextPreview(page, p)).rejects.toThrow('LIVE_DECLARATIONS_REQUIRED');
  p.radios.generativeAiAudioDeclaration = 'no'; p.radios.rememberInformation = 'true';
  await expect(fillLiveTextPreview(page, p)).rejects.toThrow('LIVE_REMEMBER_DISABLED');
});

test('reused inspection policy blocks scripts, upload, query strings and other destinations', () => {
  expect(permitsInspectionRequest(MEDIABASE_INSPECTION_URL, 'GET', 'document')).toBe(true);
  for (const [url, method, type] of [
    [MEDIABASE_INSPECTION_URL, 'POST', 'document'],
    [MEDIABASE_INSPECTION_URL, 'GET', 'script'],
    [MEDIABASE_INSPECTION_URL + '?song=private', 'GET', 'document'],
    ['https://example.test/', 'GET', 'document']
  ]) expect(permitsInspectionRequest(url, method, type)).toBe(false);
});

test('server requires a verified snapshot and consent, and rejects client-supplied fields', async () => {
  const received: unknown[] = [];
  const result: LivePreviewResult = { status: 'LIVE_TEXT_PREVIEW_VERIFIED', textFieldsChecked: 17,
    radioGroupsChecked: 5, audioFilesAttached: 0, readyForSubmission: false };
  let closed = false;
  const attached: Buffer[] = [];
  const app = await startAudioIntake({ port: 0, livePreview: {
    async open(p, audio) {
      received.push(p);
      if (!audio) return result;
      attached.push(await fs.readFile(audio.path));
      await audio.remove();
      return { ...result, status: 'LIVE_AUDIO_PREVIEW_VERIFIED', audioFilesAttached: 1, audioHashVerified: true };
    },
    async close() { closed = true; }
  } });
  try {
    const html = await (await fetch(app.origin)).text();
    const token = /data-session="([a-f0-9]+)"/.exec(html)![1];
    const headers = { Origin: app.origin, 'X-Intake-Token': token, 'Content-Type': 'application/json' };
    const send = (body: unknown, h = headers) => fetch(app.origin + '/api/live-form-preview', {
      method: 'POST', headers: h, body: JSON.stringify(body) });
    expect((await send({}, { ...headers, 'X-Intake-Token': 'wrong' })).status).toBe(403);
    expect((await send({ previewId: 'unknown', confirmTextPreview: true })).status).toBe(409);
    const bytes = buildMp3({ artist: record.artist, title: record.title, isrc: record.isrc });
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const prepared = await fetch(app.origin + '/api/prepare-form', { method: 'POST', headers: {
      ...headers, 'Content-Type': 'application/octet-stream',
      'X-Audio-Selection': encodeURIComponent(JSON.stringify({ relativePath: 'fiction.mp3', size: bytes.length, sha256 })),
      'X-Audio-Review': encodeURIComponent(JSON.stringify({ fields: Object.fromEntries(
        Object.entries(record).filter(([key]) => key !== 'rememberInformation')),
        reviewerName: 'Fictional reviewer', confirmMetadata: true, confirmAudio: true, confirmMissingIsrc: false }))
    }, body: Uint8Array.from(bytes).buffer });
    const snapshot = await prepared.json();
    expect(prepared.status).toBe(200);
    const sendAudio = (audio = bytes, consent = 'true') => fetch(app.origin + '/api/live-form-preview', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream',
        'X-Live-Preview-Id': snapshot.previewId, 'X-Confirm-Audio-Preview': consent },
      body: Uint8Array.from(audio).buffer
    });
    const body = { previewId: snapshot.previewId, confirmTextPreview: true };
    expect((await send(body)).status).toBe(409);
    expect((await sendAudio()).status).toBe(409);
    const observed = { text: { ...snapshot.plan.text, submissionId: snapshot.previewId },
      radios: snapshot.plan.radios, fileInputs: [{ name: 'audioFile', multiple: false,
        files: [{ name: 'fiction.mp3', size: bytes.length, sha256, type: 'audio/mpeg' }] }],
      submitClickCount: '0', formSubmitCount: '0' };
    const verify = () => fetch(app.origin + '/api/verify-form', { method: 'POST', headers,
      body: JSON.stringify({ previewId: snapshot.previewId, observed }) });
    expect((await (await verify()).json()).verified).toBe(true);
    expect((await send({ ...body, confirmTextPreview: false })).status).toBe(400);
    expect((await send({ ...body, fields: { title: 'injected' } })).status).toBe(400);
    expect(received).toHaveLength(0);
    expect(await (await send(body)).json()).toEqual(result);
    expect(received).toEqual([snapshot.plan]);
    expect((await sendAudio(bytes, 'false')).status).toBe(400);
    const tampered = Buffer.from(bytes);
    tampered[tampered.length - 1] ^= 1;
    expect(await (await sendAudio(tampered)).json()).toEqual({ error: 'UPLOAD_INTEGRITY_FAILED' });
    expect(attached).toHaveLength(0);
    expect(await (await sendAudio()).json()).toMatchObject({ status: 'LIVE_AUDIO_PREVIEW_VERIFIED', audioHashVerified: true });
    expect(attached).toEqual([bytes]);
    observed.text.title = 'changed'; await verify();
    expect((await send(body)).status).toBe(409);
    expect((await fetch(app.origin + '/api/submit', { method: 'POST' })).status).toBe(404);
  } finally { await app.close(); }
  expect(closed).toBe(true);
});

test('live capability is disabled by default', async () => {
  const previous = process.env.MEDIABASE_LIVE_FORM_PREVIEW;
  delete process.env.MEDIABASE_LIVE_FORM_PREVIEW;
  const app = await startAudioIntake({ port: 0 });
  try {
    const token = /data-session="([a-f0-9]+)"/.exec(await (await fetch(app.origin)).text())![1];
    const r = await fetch(app.origin + '/api/live-form-preview', { method: 'POST', headers: {
      Origin: app.origin, 'X-Intake-Token': token, 'Content-Type': 'application/json'
    }, body: '{}' });
    expect((await r.json()).error).toBe('LIVE_PREVIEW_DISABLED');
  } finally {
    await app.close();
    if (previous === undefined) delete process.env.MEDIABASE_LIVE_FORM_PREVIEW;
    else process.env.MEDIABASE_LIVE_FORM_PREVIEW = previous;
  }
});

test('browser session disables scripts and freezes all requests before showing reviewed values', async ({ browser }) => {
  let context: Awaited<ReturnType<Browser['newContext']>> | undefined;
  let fixtureRequests = 0;
  const launcher = async () => ({
    async newContext(options: Parameters<Browser['newContext']>[0]) {
      expect(options).toMatchObject({ viewport: null, javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false });
      // The test browser inherits Desktop Chrome emulation; the live browser does not.
      context = await browser.newContext({
        ...options,
        deviceScaleFactor: undefined,
        isMobile: undefined
      });
      const testContext = context;
      const newPage = testContext.newPage.bind(testContext);
      context.newPage = async () => {
        // Serve the allowed document offline. This route stays registered so a missing
        // freeze would let the second navigation load the same fixture successfully.
        await testContext.route(MEDIABASE_INSPECTION_URL, async route => {
          fixtureRequests++;
          await route.fulfill({
            contentType: 'text/html',
            body: markup() + '<script>document.body.dataset.siteScriptRan = "true"</script>'
          });
        });
        return newPage();
      };
      return context;
    },
    async close() { await context?.close(); }
  }) as unknown as Browser;
  const session = createLiveFormPreview(launcher);
  try {
    await session.open(plan());
    const page = context!.pages()[0];
    expect(fixtureRequests).toBe(1);
    await expect(page.locator('body[data-site-script-ran]')).toHaveCount(0);
    await expect(page.locator('[name=ExactTitle]')).toHaveValue(record.title);
    await expect(page.locator('[name=AudioFile]')).toBeDisabled();
    await expect(page.goto(MEDIABASE_INSPECTION_URL, { timeout: 5000 })).rejects.toThrow(/NS_ERROR|net::ERR|blocked|cancelled/i);
    expect(fixtureRequests).toBe(1);
  } finally { await session.close(); }
});

for (const mode of ['preview', 'manual', 'direct'] as const) test(`verified Mediabase form handles ${mode} mode`, async ({ browser, browserName }, info) => {
  test.skip(browserName !== 'chromium', 'The production preview opens Chromium.');
  const liveRelease = mode !== 'preview';
  const sent: Buffer[] = [];
  let context: Awaited<ReturnType<Browser['newContext']>> | undefined;
  const launcher = async () => ({
    async newContext(options: Parameters<Browser['newContext']>[0]) {
      context = await browser.newContext({ ...options, deviceScaleFactor: undefined, isMobile: undefined });
      // Keep the fixture offline even when testing a regression in the production guard.
      await context.route('**/*', route => route.abort('blockedbyclient'));
      const newPage = context.newPage.bind(context);
      context.newPage = async () => {
        const page = await newPage();
        if (mode === 'direct') await page.route('**/mbapp/NewMusicNotification', async route => {
          if (route.request().method() !== 'POST') return route.fallback();
          sent.push(route.request().postDataBuffer()!);
          await route.fulfill({ contentType: 'text/html', body: 'Fixture receipt' });
        });
        await page.route(MEDIABASE_INSPECTION_URL, route => route.fulfill({ contentType: 'text/html',
          body: markup().replace('action="/must-never-submit"',
            'action="/mbapp/NewMusicNotification" enctype="multipart/form-data"') }), { times: 1 });
        return page;
      };
      return context;
    },
    async close() { await context?.close(); }
  }) as unknown as Browser;
  const session = createLiveFormPreview(launcher);
  const bytes = buildMp3({ ...record, year: '2026' });
  const path = info.outputPath('fiction.mp3');
  await fs.mkdir(info.outputDir, { recursive: true });
  await fs.writeFile(path, bytes);
  const attempts: string[] = [];
  const audio: LivePreviewAudio = { path, recordingYear: '2026', remove: () => fs.unlink(path),
    submitted: timestamp => attempts.push(timestamp) };
  const p = plan();
  p.upload = { fileName: 'fiction.mp3', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  try {
    if (mode === 'direct') {
      audio.beginSubmit = async () => {
        expect(sent).toHaveLength(0);
        attempts.push('recorded');
      };
      expect(await session.open(p, audio, true, true)).toMatchObject({ status: 'LIVE_SUBMISSION_OUTCOME_UNKNOWN' });
      await expect(context!.pages()[0].locator('body')).toHaveText('Fixture receipt');
      expect(attempts).toHaveLength(1);
      expect(sent).toHaveLength(1);
      expect(sent[0].toString()).toContain('filename="fiction.mp3"');
      return;
    }
    if (liveRelease) {
      expect(await session.open(p, audio, true, true)).toMatchObject({ status: 'LIVE_FORM_READY_FOR_OPERATOR' });
      const page = context!.pages()[0];
      let sent: Buffer | null = null;
      await page.route('**/mbapp/NewMusicNotification', async route => {
        sent = route.request().postDataBuffer();
        await route.fulfill({ contentType: 'text/html', body: 'Fixture receipt' });
      });
      await page.getByRole('button', { name: 'Submit' }).click();
      await expect(page.locator('body')).toHaveText('Fixture receipt');
      expect(attempts).toHaveLength(1);
      // Chromium omits file bytes from intercepted network diagnostics. The file control hash was verified before submit.
      expect(Buffer.from(sent!).toString()).toContain('filename="fiction.mp3"');
      expect(Buffer.from(sent!).includes(Buffer.from(record.isrc))).toBe(true);
      return;
    }
    expect(await session.open(p, audio)).toMatchObject({ status: 'LIVE_AUDIO_PREVIEW_VERIFIED',
      audioFilesAttached: 1, audioHashVerified: true, readyForSubmission: false });
    const page = context!.pages()[0];
    await expect(page.locator('#live-preview-notice')).toContainText('Recording year: 2026');
    await expect(page.locator('[name=TrackIsrc]')).toHaveValue(record.isrc);
    await expect(page.locator('[name=AudioFile]')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Submit' })).toBeDisabled();
    expect(await page.evaluate(async () => {
      try { await fetch(location.href, { method: 'POST', body: 'fictional' }); return true; }
      catch { return false; }
    })).toBe(false);
    await page.close();
    await expect.poll(async () => fs.stat(path).then(() => true, () => false)).toBe(false);
  } finally { await session.close(); }
});

test('UI attaches verified audio only after confirmation and hides live preview after edits', async ({ page }) => {
  const opened: Buffer[] = [];
  const app = await startAudioIntake({ port: 0, livePreview: {
    async open(_plan, audio, _original, liveRelease) {
      expect(audio).toBeDefined();
      opened.push(await fs.readFile(audio!.path));
      if (liveRelease) audio!.submitted?.('2026-12-04T18:00:00.000Z');
      await audio!.remove();
      return { status: liveRelease ? 'LIVE_FORM_READY_FOR_OPERATOR' : 'LIVE_AUDIO_PREVIEW_VERIFIED', textFieldsChecked: 17, radioGroupsChecked: 5,
        audioFilesAttached: 1, audioHashVerified: true, readyForSubmission: false };
    },
    async close() {}
  } });
  try {
    await page.goto(app.origin);
    const bytes = buildMp3({ artist: record.artist, title: record.title, isrc: record.isrc });
    await page.locator('#files').setInputFiles({ name: 'fiction.mp3', mimeType: 'audio/mpeg', buffer: bytes });
    await page.locator('#inspect').click();
    await expect(page.locator('#progress')).toContainText('Complete: 1 of 1');
    await page.getByRole('button', { name: 'Review & fill form', exact: true }).click();
    const form = page.locator('#audio-review');
    await expect(page.locator('#live-preview-options')).toBeHidden();
    for (const key of ['submitterName', 'email', 'officialReleaseDate']) {
      await form.locator(`[name=${key}]`).fill(key === 'officialReleaseDate' ? '2026-12-04' : record[key as keyof typeof record] as string);
    }
    await form.locator('[name=reviewerName]').fill('Fictional reviewer');
    for (const key of ['generativeAiAudioDeclaration', 'independentLabelDeclaration',
      'christmasHanukkahDeclaration', 'canadianContentDeclaration']) {
      await form.locator(`[name=${key}]`).selectOption(record[key as keyof typeof record] as string);
    }
    await form.locator('[name=confirmMetadata]').check();
    await form.locator('[name=confirmAudio]').check();
    await page.locator('#prepare-form').click();
    await expect(page.locator('#form-workflow-status')).toContainText('independently checked');
    await expect(page.locator('#open-live-preview')).toBeDisabled();
    await page.locator('#confirm-live-preview').check();
    await page.locator('#open-live-preview').click();
    await expect(page.locator('#form-workflow-status')).toContainText('Actual Mediabase form opened');
    expect(opened).toEqual([bytes]);
    await expect(page.locator('#confirm-live-preview')).not.toBeChecked();
    await page.getByRole('button', { name: 'Back to recording', exact: true }).click();
    await expect(form).toBeVisible();
    await form.locator('[name=comments]').fill('Release reviewed');
    page.once('dialog', dialog => dialog.accept());
    await form.locator('[name=confirmMetadata]').check();
    await form.locator('[name=confirmAudio]').check();
    await page.getByRole('button', {name:'Continue to live Mediabase submission'}).click();
    await expect(page.locator('#form-workflow-status')).toContainText('click Submit on Mediabase');
    expect(opened).toEqual([bytes, bytes]);
    await page.getByRole('button', {name:'Back to recording', exact:true}).click();
    await form.locator('[name=title]').fill('Edited again');
    await expect(page.locator('#live-preview-options')).toBeHidden();
    await page.locator('#mos-audio-nav').click();
    await page.getByText('Submission history', {exact: true}).click();
    await page.getByText(/Upload attempted · outcome unknown/).click();
    await page.getByLabel('Outcome after checking Mediabase').selectOption('CONFIRMED');
    await page.getByLabel('Confirmation reference').fill('Fixture receipt 123');
    await page.getByRole('button', {name: 'Save outcome'}).click();
    const recordedOutcome = page.locator('#release-history-entries summary').filter({hasText: 'Confirmed by operator'});
    await expect(recordedOutcome).toBeVisible();
    await page.reload();
    await page.getByText('Submission history', {exact: true}).click();
    await recordedOutcome.click();
    await expect(page.getByLabel('Confirmation reference')).toHaveValue('Fixture receipt 123');
  } finally { await app.close(); }
});


for (const width of [390, 1100]) {
  test(`live preview fits a ${width}px window and retains the actual reviewed controls`, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await page.setContent('<header id="oversized-brand"><img width="4000" height="500"></header>' + markup() + '<footer id="partner-logos">Partners</footer>');
    await page.evaluate(({ textNames, radioNames }) => {
      const form = document.querySelector('form')!;
      const card = document.createElement('div'); card.className = 'mb-card';
      const title = document.createElement('h3'); title.textContent = 'Recording information'; card.append(title);
      for (const name of [...textNames, ...radioNames, 'AudioFile']) {
        const group = document.createElement('div'); group.className = 'col-sm-6 col-md-4';
        const label = document.createElement('div'); label.className = 'editor-label'; label.textContent = name;
        const field = document.createElement('div'); field.className = 'editor-field';
        for (const input of form.querySelectorAll('input')) if (input.name === name) field.append(input);
        group.append(label, field); card.append(group);
      }
      const guidelines = document.createElement('div'); guidelines.className = 'mb-card';
      guidelines.textContent = 'Fictional encoding guidelines for this offline layout test.';
      form.prepend(guidelines); form.append(card);
    }, { textNames, radioNames });
    const handle = await page.locator('form').elementHandle();
    const p = plan(); p.text.artist = 'Fictional Artist '.repeat(6).trim();
    await fillLiveTextPreview(page, p);
    expect(await handle!.evaluate(el => el === document.querySelector('form'))).toBe(true);
    await expect(page.locator('#oversized-brand')).toHaveCount(0);
    await expect(page.locator('#partner-logos')).toHaveCount(0);
    await expect(page.locator('[name=ExactArtist]')).toHaveValue(p.text.artist);
    await expect(page.locator('[name=AudioFile]')).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const columns = await page.locator('.mb-card').last().evaluate(el =>
      getComputedStyle(el).gridTemplateColumns.split(' ').length);
    expect(columns).toBe(width < 700 ? 1 : 2);
    await expect(page.getByText('Mediabase encoding guidelines', { exact: true })).toBeVisible();
  });
}
