import { test, expect } from '@playwright/test';
import { startAudioIntake } from '../src/browser/audioIntakeServer';
import { buildMp3, buildWav } from './support/audioFixtures';

const { buildReview, versionHint } = require('../web/audio-intake/review.js');

function row(path: string, format = 'MP3', extra: Record<string, unknown> = {}) {
  return {
    relativePath: path,
    result: {
      status: 'PASSED',
      reason: null,
      metadata: {
        artist: 'Fictional Artist',
        title: 'Fictional Song',
        isrc: 'USAAA2600001',
        format,
        durationSeconds: 180,
        embeddedVersion: null,
        ...extra
      }
    }
  };
}

test('matching identity and duration suggest a pair without changing rows', () => {
  const rows = [row('album/song.mp3'), row('album/song.wav', 'WAV')];
  const before = JSON.stringify(rows);
  const review = buildReview(rows);

  expect(review.possibleMatches).toHaveLength(1);
  expect(review.possibleMatches[0].isrc).toBe('USAAA2600001');
  expect(review.advisoryOnly).toBe(true);
  expect(JSON.stringify(rows)).toBe(before);
});

test('same identifier with another title does not suggest a pair', () => {
  const review = buildReview([
    row('song.mp3'),
    row('song.wav', 'WAV', { title: 'Another Song' })
  ]);

  expect(review.possibleMatches).toHaveLength(0);
  expect(review.needsReview[0].code).toBe('SHARED_ISRC_REQUIRES_REVIEW');
});

test('different durations remain a review item', () => {
  const review = buildReview([
    row('song.mp3'),
    row('song.wav', 'WAV', { durationSeconds: 183 })
  ]);

  expect(review.possibleMatches).toHaveLength(0);
  expect(review.needsReview[0].explanation).toContain('two seconds');
});

test('unknown duration or same-format repeats are not a format pair', () => {
  for (const other of [
    row('second.mp3'),
    row('second.wav', 'WAV', { durationSeconds: null })
  ]) {
    expect(
      buildReview([row('first.mp3'), other]).possibleMatches
    ).toHaveLength(0);
  }
});

test('missing identifiers are not inferred from matching titles', () => {
  const review = buildReview([
    row('song.mp3', 'MP3', { isrc: null }),
    row('song.wav', 'WAV', { isrc: null })
  ]);

  expect(review.possibleMatches).toHaveLength(0);
  expect(review.missingInfo).toHaveLength(2);
  expect(review.missingInfo[0].explanation).toContain('isrc');
});

test('filename Extended Mix and embedded Remix disagreement is flagged', () => {
  const review = buildReview([
    row('Song (Matt Consola Extended Mix) [Rye 51 Music].wav', 'WAV', {
      title: 'Song (Matt Consola Remix)'
    })
  ]);

  expect(review.needsReview[0].code).toBe('VERSION_NAME_CONFLICT');
  expect(review.needsReview[0].explanation).toContain('Matt Consola Extended Mix');
  expect(review.needsReview[0].explanation).toContain('Matt Consola Remix');
});

test('different versions are not paired when an identifier is reused', () => {
  const review = buildReview([
    row('radio.mp3', 'MP3', { title: 'Song (Radio Mix)' }),
    row('extended.wav', 'WAV', { title: 'Song (Extended Mix)' })
  ]);

  expect(review.possibleMatches).toHaveLength(0);
});

test('radio hints remain hints and Clean alone is not a version', () => {
  expect(versionHint('Song (Rafael M Peak Vibe Radio)'))
    .toBe('Rafael M Peak Vibe Radio');
  expect(versionHint('Song (1)')).toBeNull();
  expect(versionHint('Song (Clean)')).toBeNull();
  expect(versionHint('Song (House Mix) Clean')).toBe('House Mix');
});

test('possible pairs retain blockers and unreadable fields stay uncertain', () => {
  const rows: any[] = [row('song.mp3'), row('song.wav', 'WAV')];
  rows[0].result.status = 'BLOCKED';
  rows[0].result.reason = 'DUPLICATE_ID3_FRAME';
  rows[0].result.roundtrip = { field: 'year' };

  const review = buildReview(rows);
  expect(review.possibleMatches).toHaveLength(1);
  expect(review.needsReview[0].code).toBe('TECHNICAL_REVIEW_REQUIRED');
  expect(review.needsReview[0].action).toContain('year');

  const unreadable = buildReview([{
    relativePath: 'unreadable.mp3',
    result: { status: 'FAILED', reason: 'INVALID_AUDIO', metadata: null }
  }]);

  expect(unreadable.missingInfo[0].explanation).toContain('current read');
});

test('browser displays the summary and downloads it in JSON', async ({ page }) => {
  const app = await startAudioIntake({ port: 0 });

  try {
    await page.goto(app.origin);

    const tags = {
      artist: 'Fictional Artist',
      title: 'Fictional Song',
      isrc: 'USAAA2600001'
    };

    await page.locator('#files').setInputFiles([
      {
        name: 'song.mp3',
        mimeType: 'audio/mpeg',
        buffer: buildMp3(tags)
      },
      {
        name: 'song.wav',
        mimeType: 'audio/wav',
        buffer: buildWav({ id3: tags, durationSeconds: 10 })
      }
    ]);

    await page.locator('#inspect').click();

    await expect(page.locator('#progress')).toContainText(
      'Complete: 2 of 2', { timeout: 30000 }
    );

    await expect(page.locator('#review-summary')).toContainText(
      'Shared ISRC needs review'
    );

    await page.getByText('Information checks', { exact: true }).click();
    await page.locator('#review-summary details')
      .first().locator('summary').click();

    await expect(page.locator('#review-summary')).toContainText(
      'Do not merge, delete'
    );

    const pending = page.waitForEvent('download');
    await page.locator('#json').click();

    const { readFile } = await import('node:fs/promises');
    const report = JSON.parse(
      await readFile((await (await pending).path())!, 'utf8')
    );

    expect(report.reviewSummary.advisoryOnly).toBe(true);
    expect(report.reviewSummary.needsReview.length).toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});
