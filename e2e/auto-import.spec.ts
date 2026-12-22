/**
 * Auto Import, end to end: upload a made-up two-sheet workbook and walk the
 * three screens — sheets & source, column mapping, product grouping.
 */
import { test, expect } from './fixtures';
import * as XLSX from 'xlsx';

function workbook(): Buffer {
  const wb = XLSX.utils.book_new();
  // A client sheet with a title row above the headers.
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['قائمة منتجات تجريبية'],
    [],
    ['م', 'اسم الصنف', 'رقم', 'السعر', 'القسم'],
    [1, 'برجر لحم - صغير', '6280000000017', 22, 'برجر'],
    [2, 'برجر لحم - كبير', '6280000000024', 29, 'برجر'],
    [3, 'لاتيه حار', '6280000000031', 16, 'مشروبات ساخنة'],
    [4, 'لاتيه بارد', '6280000000048', 18, 'مشروبات باردة'],
    [5, 'شاي كرك', '6280000000055', 5, 'مشروبات ساخنة'],
  ]), 'المنتجات');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['ملاحظة', 'التاريخ'],
    ['اتصل بالعميل', '2026-12-01'],
  ]), 'ملاحظات');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

test('Auto Import: detects sheets, maps columns, groups products', async ({ app, page }) => {
  test.setTimeout(120_000);
  await app.goto();
  await app.openToolMatching(/Auto Import/);
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'demo.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: workbook(),
  });

  // A. Sheets & source.
  await expect(page.getByTestId('auto-import')).toBeVisible({ timeout: 30_000 });
  const products = page.getByTestId('sheet-card-0');
  await expect(products).toContainText('Row 3'); // headers found under the title
  await expect(products).toContainText('5');
  await expect(page.getByTestId('sheet-source-1')).toContainText('Not products');
  await expect(page.getByTestId('sheet-card-1').locator('input[type="checkbox"]')).not.toBeChecked();

  // B. Column mapping.
  await page.getByTestId('step-b').click();
  await expect(page.getByTestId('map-select-1')).toHaveValue('name');
  await expect(page.getByTestId('map-select-2')).toHaveValue('barcode'); // from the 13-digit values
  await expect(page.getByTestId('map-select-3')).toHaveValue('retail_price');
  await expect(page.getByTestId('map-select-4')).toHaveValue('category');
  await expect(page.getByTestId('map-select-0')).toHaveValue(''); // row numbers ignored
  await expect(page.getByTestId('required-fields')).toContainText('SKU — no column — the tool will generate one per product');

  // A manual change moves the field.
  await page.getByTestId('map-select-0').selectOption('sku');
  await expect(page.getByTestId('map-select-0')).toHaveValue('sku');
  await expect(page.getByTestId('map-row-0')).toContainText('your choice');
  await page.getByTestId('map-select-0').selectOption('');

  // C. Product grouping.
  await page.getByTestId('step-c').click();
  const counts = page.getByTestId('group-counts');
  await expect(counts).toContainText('Need your decision');
  await expect(page.getByTestId('variable-group')).toHaveCount(2); // burger (size) + latte (hot/cold, uncertain)
  await expect(page.getByTestId('variable-group').first()).toContainText('برجر لحم');
  await expect(page.getByTestId('uncertain-group')).toHaveCount(1);

  // Answer: the lattes are two simple products.
  await page.getByTestId('uncertain-group').locator('select').selectOption('simple');
  await expect(page.getByTestId('variable-group')).toHaveCount(1);

  // A group the tool is sure about can be made simple too, and back.
  const burger = page.getByTestId('variable-group').first();
  await burger.getByRole('button', { name: 'Simple' }).click();
  await expect(burger).toContainText('2 simple products — your choice');
  await expect(burger).toContainText('برجر لحم - صغير');
  await expect(counts).toContainText('5');
  await burger.getByRole('button', { name: 'Variable' }).click();
  await expect(burger).not.toContainText('your choice');

  // "Upload every product as simple": no variable products are left.
  const all = page.getByTestId('all-simple');
  await expect(all).toHaveAttribute('aria-checked', 'false');
  await all.click();
  await expect(all).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('variable-group')).toHaveCount(0);
  await expect(page.getByTestId('uncertain-group')).toHaveCount(0);
  await expect(page.getByTestId('made-simple-group')).toHaveCount(2);
  await expect(page.getByTestId('all-simple-note')).toContainText('2 variable groups');
  await all.click();
  await expect(page.getByTestId('variable-group')).toHaveCount(1);
});
