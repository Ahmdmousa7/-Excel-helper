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
  await expect(page.getByTestId('sheet-rows-0')).toContainText('3 products');
  // A missing SKU is generated: information (blue), not a warning.
  await page.getByTestId('step-b').click();
  await expect(page.getByTestId('required-sku')).toContainText('empty in 1 row');
  await expect(page.getByTestId('required-sku')).toHaveClass(/bg-blue-50/);
  await page.getByTestId('step-c').click();
  await page.getByTestId('to-phase-3').click();

  // The generated SKU is information only; the "x" column is pending. Phase 4 is locked meanwhile.
  await expect(page.getByTestId('section-info')).toContainText('the tool generated it');
  await expect(page.getByTestId('pending-sku-missing')).toHaveCount(0);
  await expect(page.getByTestId('kpi-pending')).toContainText('2');
  await expect(page.getByTestId('review-next')).toBeDisabled();
  await expect(page.getByTestId('review-tab-c')).toBeDisabled();
  await expect(page.getByTestId('phase-4')).toBeDisabled();

  // "x": the column also has "yes", so "No" is suggested; the user still picks.
  const xCard = page.getByTestId('x-card');
  await expect(xCard).toContainText('Enable Stock Management');
  await page.locator('[data-testid^="x-"][data-testid$="-no"]').first().click();
  await expect(page.locator('[data-testid^="x-"][data-testid$="-no"]').first()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('kpi-pending')).toContainText('0');
  await expect(page.getByTestId('phase-4')).toBeEnabled();
  await expect(page.getByTestId('readiness')).toContainText('ready');
  await expect(page.getByTestId('review-next')).toBeEnabled();

  // A mapping change that changes the rows asks before wiping that work.
  await page.getByTestId('phase-2').click();
  await page.getByTestId('step-b').click();
  await page.getByTestId('map-select-0').selectOption('');
  await expect(page.getByTestId('wipe-ask')).toBeVisible();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByTestId('wipe-no')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('wipe-ask')).toHaveCount(0);
  await page.getByTestId('map-select-0').selectOption('');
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
    ['Tea', 'D-1', '6281011411021:2', 4, 'Drinks'],      // part of the barcode cut off: asked apart
    ['Milk', 'D-1', '', 6, 'Drinks'],                    // duplicate SKU
    ['عصير برتقال', 'J-1', 'عصير (كبير)', 7, 'Drinks'],  // words in the barcode column: blocks
    ['Kunafa', 'K-1', '', 30, 'Sweets by kg'],
  ]), 'Products');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

test('unnamed products carry the SKU, cut-off codes and words in barcodes are shown, rejected duplicates block', async ({ app, page }) => {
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
  await expect(page.getByTestId('trimmed').first()).toContainText(':2');
  await expect(page.getByTestId('trimmed').first().locator('mark')).toHaveText(':2');
  await expect(page.getByTestId('issue-group-barcode-text')).toBeVisible();
  await expect(page.getByTestId('to-mapping')).toBeVisible();

  await page.getByTestId('decide-sku-duplicate-reject').click();
  await expect(page.getByTestId('reject-blocks-sku-duplicate')).toBeVisible();
  await expect(page.getByTestId('rejected-pill-sku-duplicate')).toBeVisible();
  await expect(page.getByTestId('next-pending')).toBeVisible();

  // Row by row: a pending row shows ⏳ until accepted or rejected.
  await page.getByTestId('view-id-repaired-trimmed').click();
  const row = page.locator('[data-testid^="issue-row-"]').first();
  await expect(row.locator('[data-testid^="wait-"]')).toBeVisible();
  await row.locator('[data-testid^="reject-"]').click();
  await expect(row.locator('[data-testid^="wait-"]')).toHaveCount(0);
  await expect(row.locator('[data-testid^="reject-"]')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('review-tab-a').click();

  // Words in the barcode column: back to the column mapping.
  await page.getByTestId('to-mapping').click();
  await expect(page.getByTestId('map-select-0')).toBeVisible();
});

test('moving between sheets in phase 3 keeps the other sheets\' open decisions counted', async ({ app, page }) => {
  test.setTimeout(120_000);
  const wb = XLSX.utils.book_new();
  for (const name of ['Drinks', 'Food']) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['Product Name', 'SKU', 'Retail Price', 'Category', 'Enable Stock Management'],
      [`${name} A`, `${name}-1`, 5, name, 'x'],
      [`${name} B`, `${name}-2`, 7, name, 'x'],
    ]), name);
  }
  await app.goto();
  await app.openToolMatching(/Auto Import/);
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'two-sheets.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })),
  });
  await expect(page.getByTestId('auto-import')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('step-c').click();
  await page.getByTestId('to-phase-3').click();
  await expect(page.getByTestId('kpi-pending')).toContainText('2');
  await expect(page.getByTestId('phase-4')).toContainText('2 decisions left');
  await page.getByTestId('sheet-picker').selectOption('1');
  await expect(page.getByTestId('kpi-pending')).toContainText('2');
  // Both sheets: before, the first sheet's results were dropped on the switch.
  await expect(page.getByTestId('phase-4')).toContainText('4 decisions left');
  await page.getByTestId('sheet-picker').selectOption('0');
  await expect(page.getByTestId('phase-4')).toContainText('4 decisions left');
});
