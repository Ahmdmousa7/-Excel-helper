/**
 * Behavior monitor: a file opened in Auto Import shows up as a run — numbers
 * and rule names only, no product names.
 */
import { test, expect } from './fixtures';
import * as XLSX from 'xlsx';

test('a checked file is logged as a run; no product data is kept', async ({ app, page }) => {
  test.setTimeout(120_000);
  await app.goto();
  await app.openToolMatching(/Behavior monitor/);
  await expect(page.getByTestId('behavior-empty')).toBeVisible();

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['اسم المنتج', 'SKU', 'سعر البيع', 'خاضع للضريبة'],
    ['برجر سري', 'B-1', 22, 'نعم'],
    ['شاي سري', '', 5, 'نعم'],   // missing SKU: generated
    ['', 'X-1', '', 'نعم'],      // empty name: blocks
  ]), 'Products');
  await app.openToolMatching(/Auto Import/);
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'behavior-demo.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })),
  });
  await expect(page.getByTestId('auto-import')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('step-c').click();
  await page.getByTestId('to-phase-3').click();
  await expect(page.getByTestId('issue-group-name-empty')).toBeVisible();

  const stored = await page.evaluate(() => localStorage.getItem('rewaa-helper:behavior') ?? '');
  expect(stored).toContain('sku-missing');
  expect(stored).not.toContain('سري');
  expect(stored).not.toContain('behavior-demo');

  await app.openToolMatching(/Behavior monitor/);
  await expect(page.getByTestId('kpi-runs')).toContainText('1');
  await expect(page.getByTestId('rule-sku-missing')).toBeVisible();
  await expect(page.getByTestId('behavior-runs')).toContainText('Stopped in 3');
  // A run's detail opens and closes from the keyboard too.
  const row = page.locator('[data-testid^="run-"]').first();
  await row.focus();
  await page.keyboard.press('Enter');
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press(' ');
  await expect(row).toHaveAttribute('aria-expanded', 'false');

  await page.getByTestId('behavior-enabled').uncheck();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('rewaa-helper:behavior') ?? '{}').enabled)).toBe(false);
});
