import { chromium } from '@playwright/test';
import { startAudioIntake } from '../src/browser/audioIntakeServer';

async function check() {
  const app = await startAudioIntake({ port: 0 });
  try {
    const browser = await chromium.launch({ timeout: 15_000 });
    try {
      const page = await browser.newPage();
      await page.route('**/*', route => route.request().url().startsWith(`${app.origin}/`)
        ? route.continue()
        : route.abort());
      const ready = await page.goto(`${app.origin}/ready`, { timeout: 10_000 });
      if (!ready?.ok() || !(await page.locator('body').textContent())?.startsWith('MOS Audio Intake is ready.')) {
        throw Error('The local readiness check did not respond.');
      }
      const intake = await page.goto(app.origin, { timeout: 10_000 });
      if (!intake?.ok() || !await page.locator('[data-session]').count()) throw Error('The local intake page could not load.');
    } finally {
      await browser.close();
    }
  } finally {
    await app.close();
  }
  console.log('MOS Audio Intake passed the local Chromium and readiness checks.');
}

check().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
