/**
 * OCR → Auto Import ("Send to Auto Import", approved prototype; the design files are not part of this repo).
 * The model is intercepted; every row is synthetic.
 *
 *   - the button stays locked while the review has open notes;
 *   - once clean, it opens Auto Import on the Rewaa sheets only, with the OCR banner;
 *   - "Back to OCR" finds the results as they were;
 *   - without a Gemini key, OCR asks for one and cannot start.
 */
import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import { UNLOCK_KEY } from '../services/betaLockStore';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

const simple = (name: string, price: number, sku: string) => ({
  Category: 'Appetizers | مقبلات', 'Product Name': name, Description: '', 'Retail Price': price,
  Type: 'Simple', 'Enable stock management': 'no', 'Product SKU': sku,
});
const juice = (value: string, price: number, sku: string) => ({
  Category: 'Juices | عصيرات', 'Product Name': 'Orange Juice | عصير برتقال', Description: '', 'Retail Price': price,
  Type: 'Variable', 'Enable stock management': 'no', 'Option 1': 'Size | الحجم', 'Option 1 Value': value, 'Variant SKU': sku,
});
const EXTRACTION = [
  simple('Hummus | حمص', 9, 'OCR-1001'),
  simple('Falafel | فلافل', 7, 'OCR-1002'),
  juice('Small | صغير', 12, 'OCR-2001'),
  juice('Large | كبير', 18, 'OCR-2002'),
];
/** The second reading agrees on every price: a clean review. */
const AGREES = [{ name: 'حمص', price: 9 }, { name: 'فلافل', price: 7 }, { name: 'عصير برتقال', price: 12 }, { name: 'عصير برتقال', price: 18 }];
/** The second reading sees Falafel at 8: one note to review. */
const DISAGREES = AGREES.map((x) => (x.name === 'فلافل' ? { ...x, price: 8 } : x));

const candidate = (text: string) => ({ candidates: [{ index: 0, finishReason: 'STOP', content: { role: 'model', parts: [{ text }] } }] });

async function interceptModel(page: Page, second: unknown) {
  await page.route(/[gG]enerateContent/, async (route) => {
    if (route.request().url().includes('streamGenerateContent')) {
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: `data: ${JSON.stringify(candidate(JSON.stringify(EXTRACTION)))}\r\n\r\n` });
    } else {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(candidate(JSON.stringify(second))) });
    }
  });
}

const ocrInput = (page: Page) => page.locator('input[type="file"][accept*=".docx"]');

async function extract(app: { openToolMatching(re: RegExp): Promise<void> }, page: Page) {
  await app.openToolMatching(/OCR Extraction/);
  await ocrInput(page).setInputFiles({ name: 'menu-1.png', mimeType: 'image/png', buffer: PNG });
  await page.getByRole('button', { name: /Start Extraction/i }).click();
  await expect(page.getByTestId('ocr-review')).toBeVisible({ timeout: 60_000 });
}

test.describe('OCR → Auto Import', () => {
  test('a clean review sends the Rewaa sheets to Auto Import; Back to OCR keeps the results', async ({ app, page }) => {
    test.setTimeout(120_000);
    await interceptModel(page, AGREES);
    await extract(app, page);

    const send = page.getByTestId('ocr-send-to-import');
    await expect(send).toBeEnabled();
    await expect(page.getByTestId('ocr-send-hint')).toContainText('no download and re-upload');
    await send.click();

    // Auto Import, on the handed-over file: the two Rewaa sheets only.
    const banner = page.getByTestId('ocr-origin');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Extracted by OCR');
    await expect(banner).toContainText('3 products'); // Hummus, Falafel, Orange Juice (2 sizes)
    await expect(page.getByTestId('phase-stepper')).toBeVisible();
    await expect(page.getByTestId('sheet-card-0')).toContainText('Rewaa Simple Products');
    await expect(page.getByTestId('sheet-card-1')).toContainText('Rewaa Variable Products');
    await expect(page.getByTestId('sheet-card-2')).toHaveCount(0);

    // Back to OCR: the same results, nothing re-run.
    await page.getByTestId('back-to-ocr').click();
    await expect(page.getByTestId('ocr-review')).toBeVisible();
    await expect(page.getByTestId('ocr-send-to-import')).toBeEnabled();
  });

  test('an open review note keeps the button locked until it is handled', async ({ app, page }) => {
    test.setTimeout(120_000);
    await interceptModel(page, DISAGREES);
    await extract(app, page);

    const send = page.getByTestId('ocr-send-to-import');
    await expect(send).toBeDisabled();
    await expect(page.getByTestId('ocr-send-hint')).toContainText('once the 1 note(s) below are reviewed');

    await page.getByRole('button', { name: 'Use 8' }).click();
    await expect(send).toBeEnabled();
    await send.click();
    await expect(page.getByTestId('ocr-origin')).toBeVisible();
  });

  test('Auto Import still locked: the PIN is asked first, and Cancel leaves the loaded file alone', async ({ shell, page }) => {
    test.setTimeout(120_000);
    await page.addInitScript((k) => { localStorage.removeItem(k); }, UNLOCK_KEY); // runs after the fixture's unlock
    await interceptModel(page, AGREES);
    await shell.goto();
    await extract(shell, page);
    await page.getByTestId('ocr-send-to-import').click();
    await expect(page.getByTestId('beta-lock')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('beta-lock')).toHaveCount(0);
    // Still on OCR, nothing handed over.
    await expect(page.getByTestId('ocr-review')).toBeVisible();
    await expect(page.getByTestId('ocr-origin')).toHaveCount(0);
    await expect(page.getByText('OCR-Rewaa-menu-1')).toHaveCount(1); // only the result card's file name, no loaded-file chip
  });

  test('prices not cross-checked: still sendable, but the hint says so', async ({ app, page }) => {
    test.setTimeout(120_000);
    await interceptModel(page, 'not a price list');
    await extract(app, page);
    await expect(page.getByTestId('ocr-send-to-import')).toBeEnabled();
    await expect(page.getByTestId('ocr-send-hint')).toContainText('not cross-checked');
    await expect(page.getByTestId('ocr-send-hint')).toContainText('menu-1.png');
  });

  test('with no Gemini key, OCR asks for one and cannot start', async ({ shell, page }) => {
    // Not shell.goto(): it stores a placeholder key. A new user, as in e2e/modal.spec.ts.
    await page.addInitScript(() => { localStorage.removeItem('gemini_api_key'); });
    await page.goto('./', { waitUntil: 'domcontentloaded' });
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 }); // opens by itself with no key
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await shell.waitUntilReady();
    await shell.openToolMatching(/OCR Extraction/);
    await expect(page.getByTestId('ocr-no-key')).toBeVisible();
    await ocrInput(page).setInputFiles({ name: 'menu-1.png', mimeType: 'image/png', buffer: PNG });
    await expect(page.getByRole('button', { name: /Start Extraction/i })).toBeDisabled();
    await page.getByTestId('ocr-add-key').click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });
});
