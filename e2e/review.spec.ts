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

  // Reject, then accept again.
  await page.getByTestId('decide-sku-missing-reject').click();
  await expect(page.getByTestId('decide-sku-missing-reject')).toHaveAttribute('aria-pressed', 'true');
  // "Accept all safe" leaves decisions on codes to the user.
  await page.getByTestId('accept-all-safe').click();
  await expect(page.getByTestId('decide-sku-missing-reject')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('decide-sku-missing-accept').click();
  await expect(page.getByTestId('decide-sku-missing-accept')).toHaveAttribute('aria-pressed', 'true');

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
  await expect(page.getByTestId('no-products')).toBeVisible();

  await page.getByTestId('tax-choice-oos').click();
  await expect(page.getByTestId('tax-status')).toContainText('Tax ready');
  await expect(page.getByTestId('no-products')).toHaveCount(0);
});
