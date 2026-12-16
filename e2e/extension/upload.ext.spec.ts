/**
 * Phase 5 in the real extension: Zoho task → backdoor link → login → plan →
 * upload → rejected rows → Zoho note with attachments.
 *
 * Zoho, Cognito, the platform and S3 are fakes (Playwright routes). Synthetic
 * data only; nothing leaves the machine.
 */
import { test as base, expect, chromium, type BrowserContext, type Page, type Route } from '@playwright/test';
import * as XLSX from 'xlsx';
import path from 'node:path';
import { AppShell } from '../pages/AppShell';

const EXT = path.resolve(process.cwd(), 'dist-extension');
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const LINK = `https://platform.rewaatech.com/magic-link-login?code=${b64url({ alg: 'none' })}.${b64url({ email: 'owner@demo.test', exp: Math.floor(Date.now() / 1000) + 7200 })}.sig`;
const TASK_URL = 'https://crm.zoho.com/crm/org123/tab/CustomModule41/456';

interface Variant { id: number; productId: number; sku: string; productName: string; name?: string; retailPrice?: number; taxType?: string; productType?: string; createdAt: string }

interface World {
  variants: Variant[];
  vat: string;
  taxId: number;
  notes: { title: string; content: string; attachments: string[] }[];
  imports: string[];
  bulk: unknown[];
  lastFile: Buffer | null;
  taskVat: string;
  deleted: number[];
}

const test = base.extend<{ ctx: BrowserContext; extId: string; world: World }>({
  // eslint-disable-next-line no-empty-pattern
  world: async ({}, use) => {
    await use({
      variants: [
        { id: 1, productId: 1, sku: 'BUN-1', productName: 'خبز', retailPrice: 0.5, taxType: 'S', createdAt: '2020-01-01T00:00:00Z' },
        { id: 2, productId: 2, sku: 'OLD-1', productName: 'قديم', retailPrice: 3, taxType: 'S', createdAt: '2020-01-01T00:00:00Z' },
      ],
      vat: '300000000000003', taxId: 1, notes: [], imports: [], bulk: [], lastFile: null, taskVat: '', deleted: [],
    });
  },
  ctx: async ({ world }, use) => {
    const ctx = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
      viewport: { width: 1400, height: 1000 },
    });
    await fakeZoho(ctx, world);
    await fakePlatform(ctx, world);
    await use(ctx);
    await ctx.close();
  },
  extId: async ({ ctx }, use) => {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker');
    await use(new URL(sw.url()).host);
  },
});

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function fakeZoho(ctx: BrowserContext, w: World) {
  await ctx.route('https://crm.zoho.com/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (!url.pathname.startsWith('/crm/v2.2/')) {
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>T-1042 - Zoho CRM</title><script>document.cookie="CSRF_TOKEN=csrf-e2e; path=/"</script><h1>Zoho task (fake)</h1>' });
    }
    expect(req.headers()['x-zcsrf-token']).toBe('crmcsrfparam=csrf-e2e');
    expect(req.headers()['x-crm-org']).toBe('123');
    const p = url.pathname.replace('/crm/v2.2/', '');
    if (p === 'Data_Collection/456' && req.method() === 'GET') {
      return json(route, { data: [{ Name: 'T-1042', Super_admin_email: 'owner@demo.test', Company_s_Tax_Number: null, Owner: { id: '9', name: 'Agent' }, Account_Name: { name: 'مطعم التجربة' } }] });
    }
    if (p === 'Data_Collection/456' && req.method() === 'PUT') {
      w.taskVat = req.postDataJSON().data[0].Company_s_Tax_Number;
      return json(route, { data: [{ code: 'SUCCESS' }] });
    }
    if (p === 'Data_Collection/456/Notes' && req.method() === 'GET') {
      return json(route, { data: [{ id: 'n1', Note_Title: null, Note_Content: `رابط: ${LINK}`, Created_Time: new Date().toISOString() }] });
    }
    if (p === 'Data_Collection/456/Notes' && req.method() === 'POST') {
      const d = req.postDataJSON().data[0];
      w.notes.push({ title: d.Note_Title, content: d.Note_Content, attachments: [] });
      return json(route, { data: [{ code: 'SUCCESS', details: { id: `note-${w.notes.length}` } }] });
    }
    const att = p.match(/^Notes\/note-(\d+)\/Attachments$/);
    if (att) {
      const body = req.postDataBuffer()?.toString('latin1') ?? '';
      const name = body.match(/filename="([^"]+)"/)?.[1] ?? '?';
      w.notes[Number(att[1]) - 1].attachments.push(Buffer.from(name, 'latin1').toString('utf8'));
      return json(route, { data: [{ code: 'SUCCESS' }] });
    }
    if (p === 'users/9') return json(route, { users: [{ zuid: '777' }] });
    return json(route, { message: `fake zoho: ${p}` }, 404);
  });
}

/** SKU / name rows of an uploaded template (Quick or Full). */
function rowsOf(buf: Buffer): { sku: string; name: string }[] {
  const wb = XLSX.read(buf, { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
  const isSku = (c: string) => /^(Product SKU|الرمز التعريفي \(SKU\))/.test(c);
  const h = rows.findIndex((r) => r.some((c) => String(c) === 'Variant SKU' || isSku(String(c))));
  const head = rows[h].map(String);
  const sku = head.indexOf('Variant SKU') >= 0 ? head.indexOf('Variant SKU') : head.findIndex(isSku);
  const name = head.findIndex((c) => /^(Product Name|اسم المنتج)/.test(c));
  return rows.slice(h + 1).filter((r) => String(r[name] ?? '') && !/^(Text|نص)/i.test(String(r[name]))).map((r) => ({ sku: String(r[sku]), name: String(r[name]) }));
}

async function fakePlatform(ctx: BrowserContext, w: World) {
  let nextId = 100;
  let result = '';
  await ctx.route('https://cognito-idp.ap-south-1.amazonaws.com/**', async (route) => {
    const req = route.request();
    const body = req.postDataJSON();
    expect(body.ClientId).toBe('e2e-client');
    if (req.headers()['x-amz-target'].endsWith('InitiateAuth')) return json(route, { Session: 's', ChallengeParameters: { USERNAME: 'u' } });
    expect(body.ClientMetadata.authType).toBe('JWT_MAGIC_LINK');
    return json(route, { AuthenticationResult: { IdToken: 'id-token-e2e' } });
  });
  await ctx.route('https://s3.ap-south-1.amazonaws.com/**', async (route) => {
    if (route.request().method() === 'PUT') { w.lastFile = route.request().postDataBuffer(); return route.fulfill({ status: 200, body: '' }); }
    return route.fulfill({ contentType: 'text/csv', body: result });
  });
  await ctx.route('https://platform.rewaatech.com/api/**', async (route) => {
    const req = route.request();
    expect(req.headers().authorization).toBe('Bearer id-token-e2e');
    const url = new URL(req.url());
    const p = url.pathname;
    const m = req.method();
    if (p === '/api/nucleus/merchants/overview') return json(route, { vatNumber: w.vat });
    if (p === '/api/nucleus/merchants') return json(route, { id: 77 });
    if (p === '/api/pulse/tax') return json(route, [{ id: 1, code: 'S', rate: 15, name: 'VAT' }, { id: 2, code: 'VATEX-SA-OOS', rate: 0 }]);
    if (p === '/api/pulse/locations') return json(route, [{ id: 1, name: 'HQ' }, { id: 2, name: 'فرع العليا' }]);
    if (p.startsWith('/api/pulse/settings/group/tax-configuration')) {
      if (m === 'PUT') w.taxId = req.postDataJSON().value.taxId;
      return json(route, { data: [{ value: { taxId: w.taxId, tax: { code: w.taxId === 1 ? 'S' : 'VATEX-SA-OOS' } } }] });
    }
    if (p === '/api/inventory-service/variants/v2') {
      const f = url.searchParams.get('filters');
      const since = f ? new Date(JSON.parse(f).createdAt[0].value[0]) : null;
      const list = w.variants.filter((v) => !since || new Date(v.createdAt) >= since);
      const off = Number(url.searchParams.get('offset')); const lim = Number(url.searchParams.get('limit'));
      return json(route, { data: list.slice(off, off + lim), meta: { total: list.length } });
    }
    if (p === '/api/inventory-service/products' && m === 'DELETE') {
      const ids: number[] = req.postDataJSON().ids;
      w.deleted.push(...ids);
      w.variants = w.variants.filter((v) => !ids.includes(v.productId));
      return json(route, {});
    }
    if (p === '/api/requestImageUploadURL') return json(route, 'https://s3.ap-south-1.amazonaws.com/fake-bucket/put');
    if (p === '/api/inventory-service/products/import') {
      const b = req.postDataJSON();
      w.imports.push(b.type);
      // Like the live platform: a Quick file is rejected as a whole.
      const first = XLSX.read(w.lastFile!, { type: 'buffer' });
      if (JSON.stringify(XLSX.utils.sheet_to_json(first.Sheets[first.SheetNames[0]], { header: 1 }).slice(0, 3)).includes('الرمز التعريفي')) {
        result = 'errors\nThe uploaded file does not match the Rewaa import template. Please download the latest template and try again.';
        return json(route, { importStarted: true });
      }
      const rows = rowsOf(w.lastFile!);
      const lines = ['Product Name,SKU,errors,rowId'];
      rows.forEach((r, i) => {
        if (r.sku === 'C-1') { lines.push(`${r.name},${r.sku},Category not found,x-${i + 3}`); return; }
        lines.push(`${r.name},${r.sku},,x-${i + 3}`);
        const id = nextId++;
        w.variants.push({ id, productId: id, sku: r.sku, productName: r.name, taxType: 'S', productType: b.type, createdAt: new Date().toISOString() });
      });
      result = '﻿' + lines.join('\r\n');
      return json(route, { importStarted: true });
    }
    if (p === '/api/inventory-service/products/import/progress') return json(route, { processedRows: 999, importResultUrl: 'https://s3.ap-south-1.amazonaws.com/fake-bucket/result.csv' });
    if (p === '/api/inventory-service/bulk-update-variants') {
      const b = req.postDataJSON();
      // Like the live platform: every row needs a numeric taxId.
      if (b.products.some((x: { taxId?: unknown }) => typeof x.taxId !== 'number')) return json(route, { message: 'products.0.taxId must be a number conforming to the specified constraints' }, 400);
      w.bulk.push(...b.products);
      return json(route, { successCount: b.products.length, errors: [] });
    }
    return json(route, { message: `fake platform: ${m} ${p}` }, 404);
  });
}

function workbook(): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['اسم المنتج', 'SKU', 'سعر البيع', 'التكلفة', 'التصنيف'],
    ['شاي كرك', 'T-1', 5, 2, 'مشروبات'],
    ['قهوة', 'C-1', 9, 3, 'مشروبات'],          // rejected by the fake platform
    ['خبز', 'BUN-1', 1, 0.3, 'مواد'],           // already in the account
    ['برجر لحم - صغير', 'B-1', 22, 10, 'برجر'],
    ['برجر لحم - كبير', 'B-2', 29, 12, 'برجر'],
  ]), 'Products');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

async function toPhase5(page: Page, extId: string) {
  const app = new AppShell(page);
  await app.goto(`chrome-extension://${extId}/index.html`);
  await app.openToolMatching(/Auto Import/);
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'upload-demo.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: workbook() });
  await expect(page.getByTestId('auto-import')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('phase-4').click();
  await expect(page.getByTestId('output-step')).toBeVisible();
  await page.getByTestId('output-tab-c').click();
  await page.getByTestId('to-phase-5').click();
  await expect(page.getByTestId('upload-step')).toBeVisible();
}

test('phase 5: connect, plan, upload, rejected rows, Zoho note', async ({ ctx, extId, world }) => {
  const zohoTab = await ctx.newPage();
  await zohoTab.goto(TASK_URL);
  const page = await ctx.newPage();
  await toPhase5(page, extId);

  // A. Connect: the client id is asked once, then the run goes through.
  await page.getByTestId('connect').click();
  await expect(page.getByTestId('conn-login')).toHaveAttribute('data-state', 'error');
  await page.getByLabel(/client ID/i).fill('e2e-client');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('conn-products')).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
  await expect(page.getByTestId('what-changed')).toContainText('300000000000003');
  await expect(page.getByTestId('what-changed')).toContainText('HQ Quantity');
  await expect(page.getByTestId('what-changed')).toContainText('1 products already');

  // B. Plan: both choices are required; nothing preselected.
  await page.getByTestId('to-plan').click();
  await page.getByTestId('dry-run').uncheck();
  await expect(page.getByTestId('open-confirm')).toBeDisabled();
  await expect(page.getByTestId('plan-blockers')).toContainText('choose');
  const [report] = await Promise.all([page.waitForEvent('download'), page.getByTestId('existing-report').click()]);
  expect(report.suggestedFilename()).toBe('existing-products-T-1042.xlsx');
  await page.getByTestId('existing-update').click();
  await page.getByTestId('delete-no').click();
  await expect(page.getByTestId('upload-order')).toContainText('1 exist');
  await page.getByTestId('open-confirm').click();
  await page.getByTestId('start-upload').click();

  // C. Result.
  await expect(page.getByTestId('zoho-note')).toBeVisible({ timeout: 60_000 });
  expect(world.imports).toEqual(['simple', 'variable']);
  expect(world.bulk).toEqual([{ productVariantId: 1, retailPrice: 1, taxId: 1 }]);
  await expect(page.getByTestId('rejected')).toContainText('Category not found');
  const note = page.getByTestId('note-text');
  await expect(note).toHaveValue(/⚠️ إعداد الحساب \(الضريبة \+ المنتجات\) – يحتاج مراجعة/);
  await expect(note).toHaveValue(/1 صف رفضتها المنصة/);
  await expect(note).toHaveValue(/crm\[user#9#777\]crm يرجى المراجعة/);
  await expect(page.getByTestId('summary-image')).toBeVisible();
  await expect(page.getByTestId('flag')).toBeChecked();

  // Fix the rejected row and upload it again.
  world.variants = world.variants.filter((v) => v.sku !== 'C-1');
  await page.getByTestId('fix-rejected').click();
  await page.getByLabel('sku 2').fill('C-1-fixed');
  await page.getByRole('button', { name: 'Upload the fixed rows' }).click();
  await expect(page.getByTestId('rejected')).toHaveCount(0, { timeout: 30_000 });
  await expect(note).toHaveValue(/✅ تم إعداد الحساب/);
  await expect(page.getByTestId('run-simple')).toHaveAttribute('data-state', 'done');

  // Post the note: one note, with its attachments.
  await page.getByTestId('flag').uncheck();
  await page.getByTestId('post-note').click();
  await expect(page.getByTestId('post-note')).toHaveText('Note added ✓');
  expect(world.notes).toHaveLength(1);
  expect(world.taskVat).toBe('300000000000003'); // copied from the platform to the task
  expect(world.notes[0].title).toBe('إعداد الحساب (الضريبة + المنتجات)');
  expect(world.notes[0].attachments.some((a) => a.startsWith('account-setup-summary-T-1042'))).toBe(true);
  expect(world.notes[0].attachments.some((a) => a.startsWith('added-products-T-1042'))).toBe(true);
  expect(world.notes[0].attachments).toContain('existing-products-T-1042.xlsx');

  await page.screenshot({ path: 'test-results/extension/phase5-result.png', fullPage: true });
});

test('phase 5: delete-all needs the account name and downloads a copy first', async ({ ctx, extId, world }) => {
  const zohoTab = await ctx.newPage();
  await zohoTab.goto(TASK_URL);
  const page = await ctx.newPage();
  await toPhase5(page, extId);
  await page.getByTestId('connect').click();
  await page.getByLabel(/client ID/i).fill('e2e-client');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('conn-products')).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
  await page.getByTestId('to-plan').click();
  await page.getByTestId('dry-run').uncheck();

  // Delete-all: the existing-products question goes away (nothing will exist).
  await page.getByTestId('delete-yes').click();
  await expect(page.getByTestId('existing-card')).toHaveCount(0);
  await expect(page.getByTestId('upload-order')).toContainText('Delete products');
  await page.getByTestId('open-confirm').click();
  await expect(page.getByTestId('start-upload')).toBeDisabled();
  await page.getByTestId('confirm-name').fill('مطعم');
  await expect(page.getByTestId('start-upload')).toBeDisabled();
  await page.getByTestId('confirm-name').fill('مطعم التجربة');
  const [backup] = await Promise.all([page.waitForEvent('download'), page.getByTestId('start-upload').click()]);
  expect(backup.suggestedFilename()).toBe('products-before-delete-T-1042.xlsx');

  await expect(page.getByTestId('zoho-note')).toBeVisible({ timeout: 60_000 });
  expect(world.deleted.sort()).toEqual([1, 2]);
  expect(world.variants.map((v) => v.sku)).not.toContain('OLD-1');
  await expect(page.getByTestId('note-text')).toHaveValue(/تم حذف المنتجات الحالية قبل الرفع، وكان عددها 2\./);
});

// Screenshots for the design folder, in Arabic: SHOTS=<dir> npm run e2e:extension
test('screenshots (Arabic)', async ({ ctx, extId }) => {
  test.skip(!process.env.SHOTS, 'only with SHOTS=<dir>');
  const dir = process.env.SHOTS!;
  const zohoTab = await ctx.newPage();
  await zohoTab.goto(TASK_URL);
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('app_lang', 'ar'));
  const app = new AppShell(page);
  await app.goto(`chrome-extension://${extId}/index.html`);
  await app.openToolMatching(/تجهيز ملف منتجات/);
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'مطعم التجربة.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: workbook() });
  await page.getByTestId('phase-4').click();
  await page.getByTestId('output-tab-c').click();
  await page.getByTestId('to-phase-5').click();
  await page.getByTestId('connect').click();
  await page.locator('#client-id').fill('e2e-client');
  await page.getByRole('button', { name: 'حفظ' }).click();
  await expect(page.getByTestId('conn-products')).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
  const shot = async (name: string) => {
    await page.getByTestId('phase-stepper').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(dir, name), fullPage: true });
  };
  await page.setViewportSize({ width: 1400, height: 1150 });
  await shot('real5-a.png');
  await page.getByTestId('to-plan').click();
  await page.getByTestId('dry-run').uncheck();
  await page.setViewportSize({ width: 1400, height: 1500 });
  await shot('real5-b.png');
  await page.getByTestId('existing-update').click();
  await page.getByTestId('delete-no').click();
  await page.getByTestId('open-confirm').click();
  await shot('real5-b2.png');
  await page.getByTestId('start-upload').click();
  await expect(page.getByTestId('zoho-note')).toBeVisible({ timeout: 60_000 });
  await page.setViewportSize({ width: 1400, height: 1900 });
  await shot('real5-c.png');
});

test('phase 5: dry run reads everything and changes nothing', async ({ ctx, extId, world }) => {
  const zohoTab = await ctx.newPage();
  await zohoTab.goto(TASK_URL);
  const page = await ctx.newPage();
  await toPhase5(page, extId);
  await page.getByTestId('connect').click();
  await page.getByLabel(/client ID/i).fill('e2e-client');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('conn-products')).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
  await page.getByTestId('to-plan').click();
  await expect(page.getByTestId('dry-run')).toBeChecked(); // on by default
  await page.getByTestId('delete-yes').click();
  await page.getByTestId('open-confirm').click();
  await page.getByTestId('start-upload').click(); // no name needed: nothing is deleted
  await expect(page.getByTestId('zoho-note')).toBeVisible({ timeout: 30_000 });
  const note = page.getByTestId('note-text');
  await expect(note).toHaveValue(/^🧪 إعداد الحساب \(الضريبة \+ المنتجات\) – تجربة فقط، لم يتم أي تغيير/);
  await expect(note).toHaveValue(/🧪 كان سيتم حذف كل المنتجات \(2\)/);
  await expect(note).toHaveValue(/🧪 كان سيتم رفع upload-demo_بسيط_Full/);
  await expect(page.getByTestId('post-note')).toBeDisabled();
  expect(world.imports).toEqual([]);
  expect(world.deleted).toEqual([]);
  expect(world.notes).toEqual([]);
  expect(world.bulk).toEqual([]);
  expect(world.variants).toHaveLength(2);
});
