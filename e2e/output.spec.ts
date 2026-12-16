/**
 * Auto Import, phase 4: the Rewaa files — plan, preview, checks, download — on a made-up file.
 */
import { test, expect } from './fixtures';
import * as XLSX from 'xlsx';
import { readFileSync } from 'node:fs';

function workbook(): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['اسم المنتج', 'SKU', 'سعر البيع', 'التكلفة', 'التصنيف', 'Product1 SKU', 'Product1 Rate'],
    ['برجر لحم - صغير', 'B-1', 22, 10, 'برجر', '', ''],
    ['برجر لحم - كبير', 'B-2', 29, 12, 'برجر', '', ''],
    ['شاي كرك', '', 5, 2, 'مشروبات', '', ''],          // SKU generated
    ['خبز', 'BUN-1', 1, 0.3, 'مواد', '', ''],
    ['ساندوتش', 'SW-1', 12, 4, 'وجبات', 'BUN-1', 1],   // composite
    ['وجبة', 'MEAL-1', 20, 8, 'وجبات', 'RAW-X', 1],    // composite, ingredient not in the file
  ]), 'Products');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

test('Auto Import phase 4: files, preview, checks, download', async ({ app, page }) => {
  test.setTimeout(120_000);
  await app.goto();
  await app.openToolMatching(/Auto Import/);
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'output-demo.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: workbook(),
  });
  await expect(page.getByTestId('auto-import')).toBeVisible({ timeout: 30_000 });

  // Straight to phase 4 from the stepper: the checks run there too.
  await page.getByTestId('phase-4').click();
  await expect(page.getByTestId('output-step')).toBeVisible();

  // A. Files: Quick AR for simple, Full for variable, composite with a missing ingredient.
  await expect(page.getByTestId('file-simple')).toContainText('2');
  await expect(page.getByTestId('tpl-quick')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('tpl-lang-ar')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('file-variable')).toBeVisible();
  await expect(page.getByTestId('missing-ingredients')).toContainText('RAW-X');
  await expect(page.getByTestId('branches')).toContainText('DEF');

  // B. Preview of the variable file: the variant name is generated without a hyphen.
  await page.getByTestId('preview-btn-variable').click();
  const table = page.getByTestId('preview-table');
  await expect(table).toContainText('برجر لحم | صغير');
  await expect(table.locator('td[data-mark="gen"]').first()).toBeVisible();
  await page.getByTestId('preview-simple').click();
  await expect(table).toContainText('Rewaa-1');
  await expect(table).toContainText('مطلوب *');

  // C. Checks: tax still waiting (ask the customer by default) → upload blocked.
  await page.getByTestId('output-tab-c').click();
  await expect(page.getByTestId('check-sku-unique')).toHaveAttribute('data-status', 'ok');
  await expect(page.getByTestId('check-ingredients')).toHaveAttribute('data-status', 'warn');
  await expect(page.getByTestId('check-tax')).toHaveAttribute('data-status', 'block');
  await expect(page.getByTestId('upload-status')).toContainText('Upload blocked');

  // Download the simple file and read it back.
  await page.getByTestId('output-tab-a').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-simple').click()]);
  expect(download.suggestedFilename()).toBe('output-demo_بسيط_Quick.xlsx');
  const wb = XLSX.read(readFileSync(await download.path()), { type: 'buffer' });
  expect(wb.SheetNames).toEqual(['AR - Product Upload']);
  const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['AR - Product Upload'], { header: 1, defval: null });
  expect(rows[0][0]).toBe('مطلوب *');
  expect(rows[1][0]).toBe('اسم المنتج *');
  expect(rows.slice(2).map((r) => r[0])).toEqual(['شاي كرك', 'خبز']);
  expect(rows[2][1]).toBe('Rewaa-1');

  // Decide the tax → the check turns green.
  await page.getByTestId('output-tab-c').click();
  await page.getByTestId('check-tax').getByRole('button').click();
  await page.getByTestId('tax-choice-oos').click();
  await page.getByTestId('to-phase-4').click();
  await page.getByTestId('output-tab-c').click();
  await expect(page.getByTestId('check-tax')).toHaveAttribute('data-status', 'ok');

  // Phase 5 on the website: the upload is extension-only.
  await page.getByTestId('to-phase-5').click();
  await expect(page.getByTestId('upload-ext-only')).toBeVisible();
});
