/**
 * Auto Import: fixes that change codes wait for an explicit decision, "x" is a
 * per-column question, a mapping change warns before wiping phase 3 work, and a
 * damaged file says so above the picker — on made-up files.
 */
import { test, expect } from './fixtures';
import * as XLSX from 'xlsx';

function workbook(): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['Product Name', 'SKU', 'Retail Price', 'Category', 'Enable Stock Management'],
    ['Tea', 'T-1', 5, 'Drinks', 'x'],
    ['Coffee', '', 9, 'Drinks', 'yes'],      // missing SKU: generated, waits for a decision
    ['Juice', 'J-1', 7, 'Drinks', 'x'],
  ]), 'Products');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

test('codes and "x" need explicit decisions; a row-changing mapping warns first', async ({ app, page }) => {
  test.setTimeout(120_000);
  await app.goto();
  await app.openToolMatching(/Auto Import/);
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'decisions-demo.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: workbook(),
  });
  await expect(page.getByTestId('auto-import')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('sheet-rows-0')).toContainText('3 product');
  await page.getByTestId('step-c').click();
  await page.getByTestId('to-phase-3').click();

  // Pending: the generated SKU and the "x" column.
  await expect(page.getByTestId('section-decide')).toBeVisible();
  await expect(page.getByTestId('pending-sku-missing')).toBeVisible();
  await expect(page.getByTestId('kpi-pending')).toContainText('3');
  await expect(page.getByTestId('review-next')).toBeDisabled();

  // "x": the column also has "yes", so "No" is suggested; the user still picks.
  const xCard = page.getByTestId('x-card');
  await expect(xCard).toContainText('Enable Stock Management');
  await page.locator('[data-testid^="x-"][data-testid$="-no"]').first().click();
  await expect(page.getByTestId('kpi-pending')).toContainText('1');

  await page.getByTestId('decide-sku-missing-accept').click();
  await expect(page.getByTestId('kpi-pending')).toContainText('0');
  await expect(page.getByTestId('readiness')).toContainText('ready');
  await expect(page.getByTestId('review-next')).toBeEnabled();

  // A mapping change that changes the rows asks before wiping that work.
  await page.getByTestId('phase-2').click();
  await page.getByTestId('step-b').click();
  await page.getByTestId('map-select-0').selectOption('');
  await expect(page.getByTestId('wipe-ask')).toBeVisible();
  await page.getByTestId('wipe-no').click();
  await expect(page.getByTestId('wipe-ask')).toHaveCount(0);
  await expect(page.getByTestId('map-select-0')).toHaveValue('name');
});

test('a damaged file is reported above the picker', async ({ app, page }) => {
  await app.goto();
  await app.openToolMatching(/Auto Import/);
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'broken.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('PK\u0003\u0004 this is not a real workbook'),
  });
  await expect(page.getByTestId('load-error')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('load-error')).toContainText('broken.xlsx');
});

function stabilize2Workbook(): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['Product Name', 'SKU', 'Barcode', 'Retail Price', 'Category'],
    ['', 'N-1', '', 5, 'Bakery'],                        // unnamed, price > 0: "منتج بدون اسم – N-1"
    ['', 'N-2', '', 0, 'Bakery'],                        // unnamed, price 0: blocks
    ['Tea', 'D-1', '6281011411021/2', 4, 'Drinks'],      // part of the barcode cut off: asked apart
    ['Milk', 'D-1', '', 6, 'Drinks'],                    // duplicate SKU
    ['عصير برتقال', 'J-1', 'عصير (كبير)', 7, 'Drinks'],  // words in the barcode column: blocks
    ['Kunafa', 'K-1', '', 30, 'Sweets by kg'],
  ]), 'Products');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

test('unnamed products carry the SKU, cut-off codes and words in barcodes are shown, rejected duplicates block, weighted by category', async ({ app, page }) => {
  test.setTimeout(120_000);
  await app.goto();
  await app.openToolMatching(/Auto Import/);
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'stabilize2-demo.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: stabilize2Workbook(),
  });
  await expect(page.getByTestId('auto-import')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('step-c').click();
  await page.getByTestId('to-phase-3').click();

  await expect(page.getByTestId('issue-group-name-placeholder')).toContainText('منتج بدون اسم – N-1');
  await expect(page.getByTestId('issue-group-name-empty')).toBeVisible();
  await expect(page.getByTestId('trimmed').first()).toContainText('/2');
  await expect(page.getByTestId('trimmed').first().locator('mark')).toHaveText('/2');
  await expect(page.getByTestId('issue-group-barcode-text')).toBeVisible();
  await expect(page.getByTestId('to-mapping')).toBeVisible();

  await page.getByTestId('decide-sku-duplicate-reject').click();
  await expect(page.getByTestId('reject-blocks-sku-duplicate')).toBeVisible();

  const card = page.getByTestId('weighted-card');
  await card.locator('summary').click();
  const kunafa = card.locator('tr', { hasText: 'Sweets by kg' });
  await kunafa.locator('[data-testid$="-yes"]').click();
  await expect(kunafa.locator('[data-testid$="-yes"]')).toHaveClass(/bg-indigo-600/);

  // Words in the barcode column: back to the column mapping.
  await page.getByTestId('to-mapping').click();
  await expect(page.getByTestId('map-select-0')).toBeVisible();
});
