/**
 * Auto Import, phase 3: check & fix, then the tax decision — on a made-up file.
 */
import { test, expect } from './fixtures';
import * as XLSX from 'xlsx';

function workbook(): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['اسم المنتج', 'SKU', 'سعر البيع', 'التكلفة', 'التصنيف', 'خاضع للضريبة'],
    ['برجر لحم - صغير', 'B-1', 22, 10, 'برجر', 'نعم'],
    ['برجر لحم - كبير', 'B-2', 29, 12, 'برجر', 'نعم'],
    ['', 'X-1', '', 1, 'مشروبات', 'نعم'],         // empty name, no price: blocks
    ['شاي كرك', '', 5, 2, 'مشروبات', 'نعم'],      // missing SKU: generated
    ['كيك', 'K-1', 18, 23, 'حلا', 'لا'],          // cost above price
  ]), 'Products');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

test('Auto Import phase 3: issues, fix a blocking row, tax decision', async ({ app, page }) => {
  test.setTimeout(120_000);
  await app.goto();
  await app.openToolMatching(/Auto Import/);
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'review-demo.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: workbook(),
  });
  await expect(page.getByTestId('auto-import')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('step-c').click();
  await page.getByTestId('to-phase-3').click();

  // A. Summary.
  await expect(page.getByTestId('review-step')).toBeVisible();
  await expect(page.getByTestId('issue-group-name-empty')).toBeVisible();
  await expect(page.getByTestId('issue-group-sku-missing')).toContainText('Rewaa-1');
  await expect(page.getByTestId('issue-group-loss-alert')).toBeVisible();
  await expect(page.getByTestId('issue-group-name-hyphen-variable')).toBeVisible(); // the burger sizes are one variable product
  await expect(page.getByTestId('readiness')).toContainText('1 issue');

  // A generated SKU is information: nothing to accept or reject.
  await expect(page.getByTestId('section-info')).toBeVisible();
  await expect(page.getByTestId('decide-sku-missing-reject')).toHaveCount(0);
  await page.getByTestId('accept-all-safe').click();

  // B. Fix the empty name.
  await page.getByTestId('fix-here-name-empty').click();
  const input = page.getByTestId('edit-2-0');
  await input.fill('ماء صحتين');
  await input.press('Enter');
  await expect(page.getByTestId('issue-row-2')).toContainText('Fixed');
  await page.getByTestId('review-tab-a').click();
  await expect(page.getByTestId('readiness')).toContainText('ready');
  await expect(page.getByTestId('issue-group-name-empty')).toHaveCount(0);

  // C. Tax: no VAT number anywhere → ask the customer by default, upload blocked.
  await page.getByTestId('review-next').click();
  await expect(page.getByTestId('tax-file-summary')).toContainText('yes: 4 · no: 1');
  await expect(page.getByTestId('tax-status')).toContainText('Waiting for the customer');
  await expect(page.getByTestId('zoho-note')).toBeVisible();

  await page.getByTestId('tax-choice-vat').click();
  await page.getByTestId('vat-input').fill('12345');
  await expect(page.getByTestId('tax-status')).toContainText('Invalid VAT number');
  await page.getByTestId('vat-input').fill('300000000000003');
  await expect(page.getByTestId('tax-status')).toContainText('Tax ready');
  await expect(page.getByTestId('no-products')).toHaveCount(0); // registered: every product S, no choice left

  await page.getByTestId('tax-choice-oos').click();
  await expect(page.getByTestId('tax-status')).toContainText('Tax ready');
  await expect(page.getByTestId('no-products')).toHaveCount(0);
});

test('registered merchant + products marked "out of scope" by name: ask, no default', async ({ app, page }) => {
  test.setTimeout(120_000);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['اسم المنتج', 'SKU', 'سعر البيع', 'خاضع للضريبة'],
    ['قهوة', 'C-1', 12, 'نعم'],
    ['خبز', 'C-2', 3, 'خارج النطاق'],
    ['حليب', 'C-3', 6, 'VATEX-SA-OOS'],
  ]), 'Products');
  await app.goto();
  await app.openToolMatching(/Auto Import/);
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'oos-demo.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })),
  });
  await expect(page.getByTestId('auto-import')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('step-c').click();
  await page.getByTestId('to-phase-3').click();
  await expect(page.getByTestId('review-step')).toBeVisible();
  await page.getByTestId('review-tab-c').click();

  await expect(page.getByTestId('explicit-oos')).toHaveCount(0); // not registered yet
  await page.getByTestId('tax-choice-vat').click();
  await page.getByTestId('vat-input').fill('300000000000003');
  const card = page.getByTestId('explicit-oos');
  await expect(card).toContainText('(2)');
  await expect(card).toContainText('خبز');
  await expect(page.getByTestId('tax-status')).toContainText('out of scope');
  // Behavior log: the question is kept even before it is answered.
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('rewaa-helper:behavior') ?? '{}').runs?.at(-1)?.tax)).toEqual({ registered: true, explicitOos: { rows: 2 } });
  await page.getByTestId('tax-choice-oos-keep').click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('rewaa-helper:behavior') ?? '{}').runs?.at(-1)?.tax?.explicitOos?.chosen)).toBe('oos');
  await expect(page.getByTestId('tax-status')).toContainText('Tax ready');
  await page.getByTestId('tax-choice-oos-s').click();
  await expect(page.getByTestId('tax-status')).toContainText('Tax ready');
});

test('deleting the "out of scope" rows removes the question: no dead end', async ({ app, page }) => {
  test.setTimeout(120_000);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['اسم المنتج', 'SKU', 'سعر البيع', 'خاضع للضريبة'],
    ['قهوة', 'C-1', 12, 'نعم'],
    ['', 'C-2', '', 'خارج النطاق'],   // no name, no price: blocks
    ['', 'C-3', '', 'OOS'],
  ]), 'Products');
  await app.goto();
  await app.openToolMatching(/Auto Import/);
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'oos-delete.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })),
  });
  await expect(page.getByTestId('auto-import')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('step-c').click();
  await page.getByTestId('to-phase-3').click();
  await page.getByTestId('fix-here-name-empty').click();
  await page.getByTestId('delete-1').click();
  await page.getByTestId('delete-2').click();
  await page.getByTestId('review-tab-c').click();
  await page.getByTestId('tax-choice-vat').click();
  await page.getByTestId('vat-input').fill('300000000000003');
  await expect(page.getByTestId('tax-status')).toContainText('Tax ready');
  await expect(page.getByTestId('explicit-oos')).toHaveCount(0);
});
