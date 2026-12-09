import { test, expect } from '@playwright/test';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startAudioIntake } from '../src/browser/audioIntakeServer';
import { prepareAudioFormPreview, validateAudioFormReview } from '../src/audio/audioFormPreparation';
import { buildMp3, buildWav, buildId3Tag, buildId3Frame } from './support/audioFixtures';

const tags = {
  artist: 'Fictional Artist',
  title: 'Fictional Song',
  isrc: 'USAAA2600001'
};
const fields = {
  artist: tags.artist,
  title: tags.title,
  isrc: tags.isrc,
  submitterName: 'Fictional Submitter',
  email: 'fiction@example.test',
  officialReleaseDate: '12/02/2026',
  generativeAiAudioDeclaration: 'no',
  independentLabelDeclaration: 'yes',
  christmasHanukkahDeclaration: 'no',
  canadianContentDeclaration: 'no'
};

const review = () => ({
  fields: { ...fields },
  reviewerName: 'Fictional Reviewer',
  confirmMetadata: true,
  confirmAudio: true,
  confirmMissingIsrc: false
});

const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');
let app: Awaited<ReturnType<typeof startAudioIntake>>;
let directory: string, token: string;

test.beforeEach(async () => {
  directory = await fs.mkdtemp(join(tmpdir(), 'audio-form-test-'));
  app = await startAudioIntake({ port: 0, tempRoot: directory });
  token = /data-session="([a-f0-9]+)"/.exec(
    await (await fetch(app.origin)).text()
  )![1];
});

test.afterEach(async () => {
  await app.close();
  await fs.rm(directory, { recursive: true, force: true });
});

function request(bytes: Buffer, r: unknown = review(), sha256 = digest(bytes)) {
  return fetch(app.origin + '/api/prepare-form', {
    method: 'POST',
    headers: {
      Origin: app.origin,
      'X-Intake-Token': token,
      'Content-Type': 'application/octet-stream',
      'X-Audio-Selection': encodeURIComponent(JSON.stringify({
        relativePath: 'folder/song.mp3', size: bytes.length, sha256
      })),
      'X-Audio-Review': encodeURIComponent(JSON.stringify(r))
    },
    body: Uint8Array.from(bytes).buffer
  });
}

for (const format of ['MP3', 'WAV']) {
  test(`reviewed ${format} produces a fill-only plan without changing source`, async () => {
    const bytes = format === 'MP3' ? buildMp3(tags) : buildWav({ id3: tags });
    const file = join(directory, 'source.' + format.toLowerCase());
    await fs.writeFile(file, bytes);

    const result = await prepareAudioFormPreview(
      file, 'private/song.' + format.toLowerCase(), review()
    );

    expect(result.status).toBe('FORM_PREVIEW_PREPARED');
    if (!result.plan || !result.review) return;
    expect(result.plan.text.artist).toBe(tags.artist);
    expect(result.plan.upload?.sha256).toBe(digest(bytes));
    expect(result.readyForSubmission).toBe(false);
    expect(result.submissionAttempts).toBe(0);
    expect(result.review.reviewerName).toBe('Fictional Reviewer');
    expect(await fs.readFile(file)).toEqual(bytes);
  });
}

test('review cannot inject paths, approval state, destination or guessed declarations', () => {
  for (const bad of [
    { ...review(), confirmMetadata: false },
    { ...review(), confirmAudio: false },
    { ...review(), fields: { ...fields, audioFilePath: '/private/file.mp3' } },
    { ...review(), fields: { ...fields, approvalStatus: 'APPROVED' } },
    { ...review(), destination: 'https://www2.mediabase.com' },
    { ...review(), fields: { ...fields, canadianContentDeclaration: '' } },
    { ...review(), fields: { ...fields, isrc: '' } }
  ]) {
    expect(() => validateAudioFormReview(bad)).toThrow();
  }
});

test('hash mismatch and missing explicit review never produce a prepared form', async () => {
  const bytes = buildMp3(tags);
  expect((await request(bytes, {
    ...review(), confirmAudio: false
  })).status).toBe(400);

  const res = await request(bytes, review(), '0'.repeat(64));
  expect(res.status).toBe(422);
  expect((await res.json()).error).toBe('UPLOAD_INTEGRITY_FAILED');
  expect(await fs.readdir(directory)).toEqual([]);
});

test('duplicate TYER stays blocked and temporary copies are deleted', async () => {
  const duplicate = buildId3Frame('TYER',
    Buffer.concat([Buffer.from([0]), Buffer.from('2026')]));
  const bytes = Buffer.concat([
    buildId3Tag({ ...tags, year: '2026' }, 3, [duplicate]),
    buildMp3()
  ]);

  const result = await (await request(bytes)).json();
  expect(result.status).toBe('BLOCKED');
  expect(result.reason).toBe('DUPLICATE_ID3_FRAME');
  expect(await fs.readdir(directory)).toEqual([]);
});

test('identity disagreement requires tag preparation rather than a silent attachment', async () => {
  const result = await (await request(buildMp3(tags), {
    ...review(),
    fields: { ...fields, title: 'Different Recording' }
  })).json();

  expect(result.status).toBe('BLOCKED');
  expect(result.reason).toBe('REVIEWED_AUDIO_TAG_CONFLICT');
});

test('independent verification rejects wrong fields or file hash and submission is unavailable', async () => {
  const bytes = buildMp3(tags);
  const result = await (await request(bytes)).json();
  expect(result.status).toBe('FORM_PREVIEW_PREPARED');

  const observed = {
    text: { ...result.plan.text, submissionId: result.previewId },
    radios: result.plan.radios,
    fileInputs: [{
      name: 'audioFile', multiple: false,
      files: [{
        name: 'song.mp3', size: bytes.length,
        type: 'audio/mpeg', sha256: digest(bytes)
      }]
    }],
    submitClickCount: '0',
    formSubmitCount: '0'
  };

  const verify = (input: unknown, auth = token) =>
    fetch(app.origin + '/api/verify-form', {
      method: 'POST',
      headers: {
        Origin: app.origin,
        'X-Intake-Token': auth,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ previewId: result.previewId, observed: input })
    });

  expect((await (await verify(observed)).json()).verified).toBe(true);
  expect((await (await verify({
    ...observed, text: { ...observed.text, title: 'Wrong' }
  })).json()).verified).toBe(false);

  const badFile = structuredClone(observed);
  badFile.fileInputs[0].files[0].sha256 = '0'.repeat(64);
  expect((await (await verify(badFile)).json()).verified).toBe(false);
  expect((await verify(observed, 'wrong')).status).toBe(403);
  expect((await fetch(app.origin + '/mock-mediabase/submit', {
    method: 'POST'
  })).status).toBe(404);
});

test('folder to reviewed form attaches the selected file, never submits and invalidates edits', async ({ page }) => {
  const errors: string[] = [], outgoing: string[] = [];
  page.on('request', req => outgoing.push(req.url()));
  page.on('pageerror', e => errors.push(e.message));

  await page.goto(app.origin);
  const folder = join(directory, 'selection');
  await fs.mkdir(folder);
  const source = join(folder, 'song.mp3');
  const bytes = buildMp3(tags);
  await fs.writeFile(source, bytes);

  await page.locator('#folder').setInputFiles(folder);
  await page.locator('#inspect').click();
  await expect(page.locator('#progress')).toContainText('Complete: 1 of 1');
  await page.getByRole('button', {
    name: 'Review & fill form', exact: true
  }).click();

  const form = page.locator('#audio-review');
  await expect(form.locator('[name=artist]')).toHaveValue(tags.artist);
  await expect(form.locator('[name=generativeAiAudioDeclaration]')).toHaveValue('no');
  await expect(form.locator('[name=independentLabelDeclaration]')).toHaveValue('yes');
  await expect(form.locator('[name=christmasHanukkahDeclaration]')).toHaveValue('no');
  await expect(form.locator('[name=canadianContentDeclaration]')).toHaveValue('no');
  await expect(form.locator('[name=confirmMetadata]')).not.toBeChecked();
  await form.locator('[name=submitterName]').fill(fields.submitterName);
  await form.locator('[name=email]').fill(fields.email);
  await form.locator('[name=reviewerName]').fill('Fictional Reviewer');
  await form.locator('[name=officialReleaseDate]').fill('2026-12-02');

  for (const key of [
    'generativeAiAudioDeclaration', 'independentLabelDeclaration',
    'christmasHanukkahDeclaration', 'canadianContentDeclaration'
  ]) {
    await form.locator(`[name=${key}]`).selectOption(
      fields[key as keyof typeof fields]
    );
  }

  await form.locator('[name=confirmMetadata]').check();
  await form.locator('[name=confirmAudio]').check();
  await page.locator('#prepare-form').click();

  await expect(page.locator('#form-workflow-status')).toContainText(
    'independently checked', { timeout: 30000 }
  );

  const frame = page.frameLocator('#prepared-form');
  await expect(frame.locator('[name=title]')).toHaveValue(tags.title);
  await expect(frame.locator('#audio-file')).toBeDisabled();
  await expect(frame.locator('#submit')).toBeDisabled();

  const actualFile = await frame.locator('#audio-file').evaluate(
    (input: HTMLInputElement) => input.files![0].name
  );
  expect(actualFile).toBe('song.mp3');
  await expect(frame.locator('#mediabase-form')).toHaveAttribute(
    'data-submit-count', '0'
  );

  expect(outgoing.every(url => url.startsWith(app.origin))).toBe(true);
  expect(outgoing.some(url => url.includes('/mock-mediabase/submit'))).toBe(false);
  expect(errors).toEqual([]);
  expect(await fs.readFile(source)).toEqual(bytes);

  await page.getByRole('button', { name: 'Back to recording', exact: true }).click();
  await form.locator('[name=title]').fill('Changed title');
  await expect(page.locator('#prepared-form')).toBeHidden();
  await expect(form.locator('[name=confirmMetadata]')).not.toBeChecked();
});

test('saved submitter defaults prefill a review after reload and can be cleared', async ({ page }) => {
  await page.goto(app.origin);
  const setup = page.locator('#submitter-profile');
  const defaults = {
    submitterName: 'Fictional Submitter',
    company: 'Example Studio',
    phone: '555-0104',
    label: 'Example Records',
    email: 'fiction@example.test',
    reviewerName: 'Fictional Reviewer'
  };
  await page.getByText('Submitter setup', { exact: true }).click();
  for (const [name, value] of Object.entries(defaults)) {
    await setup.locator(`[name=${name}]`).fill(value);
  }
  await setup.getByRole('button', { name: 'Save defaults' }).click();
  await expect(setup.getByRole('status')).toContainText('Defaults saved');

  const source = join(directory, 'song.mp3');
  await fs.writeFile(source, buildMp3(tags));
  const openReview = async () => {
    await page.locator('#files').setInputFiles(source);
    await page.getByRole('button', { name: 'Inspect selected audio' }).click();
    await page.getByRole('button', { name: 'Review & fill form', exact: true }).click();
  };

  await page.reload();
  await openReview();
  const form = page.locator('#audio-review');
  for (const [name, value] of Object.entries(defaults)) {
    await expect(form.locator(`[name=${name}]`)).toHaveValue(value);
  }
  await expect(form.locator('[name=confirmMetadata]')).not.toBeChecked();
  await expect(form.locator('[name=confirmAudio]')).not.toBeChecked();
  await expect(form.locator('[name=independentLabelDeclaration]')).toHaveValue('yes');
  await form.locator('[name=independentLabelDeclaration]').selectOption('no');
  await expect(form.locator('[name=independentLabelDeclaration]')).toHaveValue('no');
  await form.locator('[name=label]').fill('One Release Label');
  await page.reload();
  await openReview();
  await expect(form.locator('[name=label]')).toHaveValue(defaults.label);

  await page.getByRole('button', { name: 'Return to audio intake', exact: true }).click();
  await page.getByText('Submitter setup', { exact: true }).click();
  await setup.getByRole('button', { name: 'Clear saved defaults' }).click();
  await expect(setup.getByRole('status')).toContainText('Saved defaults cleared');
  await page.reload();
  await openReview();
  await expect(form.locator('[name=label]')).toHaveValue('');
  await expect(form.locator('[name=email]')).toHaveValue('');
});

test('only explicit release dates prefill, including when recording date also exists', async ({ page }) => {
  await page.goto(app.origin);
  const dateFrame = (id: string, value: string) =>
    buildId3Frame(id, Buffer.concat([Buffer.from([0]), Buffer.from(value)]), 4);
  const recordingDate = dateFrame('TDRC', '2026-01-03');
  const releaseDate = dateFrame('TDRL', '2026-02-04');
  const variants = [
    { filename: '1-recording-date.mp3', frames: [recordingDate], expected: '' },
    { filename: '2-release-date.mp3', frames: [recordingDate, releaseDate], expected: '2026-02-04' }
  ];
  await page.locator('#files').setInputFiles(variants.map(variant => ({
    name: variant.filename,
    mimeType: 'audio/mpeg',
    buffer: Buffer.concat([buildId3Tag(tags, 4, variant.frames), buildMp3()])
  })));
  await page.getByRole('button', { name: 'Inspect selected audio' }).click();
  await expect(page.locator('#progress')).toContainText('Complete: 2 of 2');
  for (const variant of variants) {
    if (await page.getByRole('button', {
      name: 'Return to audio intake', exact: true
    }).isVisible()) {
      await page.getByRole('button', {
        name: 'Return to audio intake', exact: true
      }).click();
    }
    await page.getByRole('row').filter({ hasText: variant.filename })
      .getByRole('button', { name: 'Review & fill form', exact: true }).click();
    await expect(page.locator('#audio-review [name=officialReleaseDate]')).toHaveValue(variant.expected);
  }
  await page.locator('#audio-review [name=officialReleaseDate]').fill('2027-04-09');
  await page.getByText('Apply release date to selected tracks').click();
  await page.getByRole('button', {name:'Select all tracks'}).click();
  await page.getByRole('button', {name:'Apply date to checked tracks'}).click();
  await page.getByRole('button', { name: 'Return to audio intake', exact: true }).click();
  await page.getByRole('row').filter({hasText:variants[0].filename}).getByRole('button',{name:'Review & fill form'}).click();
  await expect(page.locator('#audio-review [name=officialReleaseDate]')).toHaveValue('2027-04-09');
  async function stageCurrent() {
    const form = page.locator('#audio-review');
    await form.locator('[name=submitterName]').fill(fields.submitterName);
    await form.locator('[name=email]').fill(fields.email);
    await form.locator('[name=reviewerName]').fill('Fictional Reviewer');
    for (const key of ['generativeAiAudioDeclaration', 'independentLabelDeclaration',
      'christmasHanukkahDeclaration', 'canadianContentDeclaration'] as const) {
      await form.locator(`[name=${key}]`).selectOption(fields[key]);
    }
    await form.locator('[name=confirmMetadata]').check();
    await form.locator('[name=confirmAudio]').check();
    await form.getByRole('button', {name:'Stage for submission'}).click();
    await expect(page.locator('#form-workflow-status')).toHaveText('Recording staged for submission.');
  }
  await stageCurrent();
  await page.getByRole('button', {name:'Back to recording', exact:true}).click();
  await page.getByRole('button', {name:'Return to audio intake', exact:true}).click();
  await page.getByRole('row').filter({hasText:variants[1].filename}).getByRole('button',{name:'Review & fill form'}).click();
  await expect(page.locator('#audio-review [name=officialReleaseDate]')).toHaveValue('2027-04-09');
  await stageCurrent();
  const attempts = new Set<string>();
  await page.route('**/api/live-release', async route => {
    const request = route.request();
    expect(request.headers()['x-submit-staged']).toBe('true');
    attempts.add(request.headers()['x-live-preview-id']);
    if (attempts.size === 1) await route.abort();
    else await route.fulfill({json:{status:'LIVE_SUBMISSION_OUTCOME_UNKNOWN'}});
  });
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', {name:'Submit selected recordings'}).click();
  await expect(page.getByText('Outcome unclear · check Submission history and email', {exact:false})).toBeVisible();
  await expect(page.getByText('Awaiting confirmation email', {exact:false})).toBeVisible();
  expect(attempts.size).toBe(2);
});

test('versions sharing an ISRC retain separate recording identities', async () => {
  const ids: string[] = [];

  for (const version of ['Radio Mix', 'Extended Mix']) {
    const title = 'Fictional Song (' + version + ')';
    const file = join(directory, version + '.mp3');
    await fs.writeFile(file, buildMp3({ ...tags, title }));

    const result = await prepareAudioFormPreview(file, version + '.mp3', {
      ...review(), fields: { ...fields, title, version }
    });

    expect(result.status).toBe('FORM_PREVIEW_PREPARED');
    if (result.recordingId) ids.push(result.recordingId);
  }

  expect(new Set(ids).size).toBe(2);
});

test('preparation requires this session and rejects invalid dates', async () => {
  const bytes = buildMp3(tags);
  const invalidDate = await request(bytes, {
    ...review(), fields: { ...fields, officialReleaseDate: '02/30/2026' }
  });
  expect(invalidDate.status).toBe(400);
  expect((await invalidDate.json()).reason).toBe('INVALID_RELEASE_DATE');

  const forbidden = await fetch(app.origin + '/api/prepare-form', {
    method: 'POST',
    headers: {
      Origin: 'https://example.test',
      'Content-Type': 'application/octet-stream'
    },
    body: Uint8Array.from(bytes).buffer
  });

  expect(forbidden.status).toBe(403);
  expect(await fs.readdir(directory)).toEqual([]);
});

test('an embedded version cannot be silently replaced in the form', async () => {
  const file = join(directory, 'version.mp3');
  await fs.writeFile(file, buildMp3({ ...tags, version: 'Radio Mix' }));

  const result = await prepareAudioFormPreview(file, 'version.mp3', {
    ...review(), fields: { ...fields, version: 'Extended Mix' }
  });

  expect(result.status).toBe('BLOCKED');
  expect(result.reason).toBe('REVIEWED_AUDIO_TAG_CONFLICT');
  expect(result.field).toBe('version');
});
