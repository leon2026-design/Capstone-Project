import { expect, type Page } from "@playwright/test";
import {
  reviewAndApproveRecord,
  validateRecordForPreparation,
  type DemoRecording,
  type PreparationContext
} from "../metadata/recordValidation";

// Preserve the existing public exports.
export {
  getArtistAttributionProblem,
  isValidDate,
  normalizeDeclarationValue,
  reviewAndApproveRecord,
  validateRecordForPreparation,
  type DeclarationValue,
  type DemoRecording,
  type IsrcValidation,
  type PreparationContext,
  type RecordReviewOptions
} from "../metadata/recordValidation";

import { expectedFormState, type ExpectedFormState } from "../submission/formPreflight";

const { applyMediabaseFields } = require("../../web/audio-intake/form-fields.js") as {
  applyMediabaseFields: (plan: ExpectedFormState) => void
};

export const approveRecordForPreparation = reviewAndApproveRecord;
export const ensureReadyForBrowserPreparation = validateRecordForPreparation;

export async function prepareMediabaseForm(
  page: Page,
  record: DemoRecording,
  context: PreparationContext = {}
) {
  validateRecordForPreparation(record, context);
  await page.evaluate(applyMediabaseFields, expectedFormState(record, null, ""));

  const audioFileInput = page.locator('#audio-file');
  expect(
    await audioFileInput.evaluate((input: HTMLInputElement) => input.multiple)
  ).toBe(false);

  if (record.audioFilePath) {
    await audioFileInput.setInputFiles(record.audioFilePath);
  }

  const expectedAudioFileCount = record.audioFilePath ? 1 : 0;
  await expect.poll(() =>
    audioFileInput.evaluate((input: HTMLInputElement) => input.files?.length ?? 0)
  ).toBe(expectedAudioFileCount);

  await expect(page.locator('#submit')).toHaveAttribute('data-click-count', '0');
  await expect(page.locator('#mediabase-form')).toHaveAttribute('data-submit-count', '0');
}
