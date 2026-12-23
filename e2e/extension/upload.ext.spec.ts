/**
 * Phases 5 and 6 in the real extension: Zoho task → backdoor link → login →
 * plan → upload → rejected rows → Zoho note with attachments; and the
 * manufactured products (recipes) created one request each, then matched.
 *
 * Zoho, Cognito, the platform and S3 are fakes (Playwright routes). Synthetic
 * data only; nothing leaves the machine.
 */
import { test as base, expect, chromium, type BrowserContext, type Download, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import * as XLSX from 'xlsx';
import path from 'node:path';
import { AppShell } from '../pages/AppShell';
import { BETA_LOCK } from '../../utils/core/betaLockConfig';
import { UNLOCK_KEY } from '../../services/betaLockStore';

const EXT = path.resolve(process.cwd(), 'dist-extension');
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const LINK = `https://platform.rewaatech.com/magic-link-login?code=${b64url({ alg: 'none' })}.${b64url({ email: 'owner@demo.test', exp: Math.floor(Date.now() / 1000) + 7200 })}.sig`;
const TASK_URL = 'https://crm.zoho.com/crm/org123/tab/CustomModule41/456';

interface Variant { id: number; productId: number; sku: string; productName: string; name?: string; retailPrice?: number; taxType?: string; productType?: string; createdAt: string; cost?: number; sourcing?: string }
interface Detail { id: number; name: string; category: { id: number; name: string } | null; variants: { id: number; sku: string; sourcing: string; ingredients: { productSku: string; quantity: number; unit: string }[]; locations: { locationId: number; retailPrice: string; tax: { code: string } }[] }[] }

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
  /** Phase 6: products by id as GET /products/{id} returns them, the bodies posted, the categories. */
  details: Map<number, Detail>;
  posted: Record<string, unknown>[];
  categories: { id: number; name: string }[];
  /** Every import request, and the file it imported. */
  importBodies: Record<string, unknown>[];
  importFiles: Buffer[];
  /** The client id the platform's public login page shows; empty: the page has none (the id is asked). */
  publicClientId: string;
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
      details: new Map(), posted: [], categories: [{ id: 1, name: 'مشروبات ساخنة | Hot drinks' }], importBodies: [], importFiles: [],
      publicClientId: '',
    });
  },
  ctx: async ({ world }, use) => {
    const ctx = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
      viewport: { width: 1400, height: 1000 },
    });
    // Unlocked, as on the maintainer's device (the beta PIN is tested in e2e/beta-lock.spec.ts).
    await ctx.addInitScript(([k, v]) => { try { localStorage.setItem(k, v); } catch { /* other origins */ } }, [UNLOCK_KEY, BETA_LOCK.hash] as const);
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
function rowsOf(buf: Buffer): { sku: string; name: string; category: string }[] {
  const wb = XLSX.read(buf, { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
  const isSku = (c: string) => /^(Product SKU|الرمز التعريفي \(SKU\))/.test(c);
  const h = rows.findIndex((r) => r.some((c) => String(c) === 'Variant SKU' || isSku(String(c))));
  const head = rows[h].map(String);
  const sku = head.indexOf('Variant SKU') >= 0 ? head.indexOf('Variant SKU') : head.findIndex(isSku);
  const name = head.findIndex((c) => /^(Product Name|اسم المنتج)/.test(c));
  const cat = head.findIndex((c) => /^(Category|فئة المنتج)/.test(c));
  return rows.slice(h + 1).filter((r) => String(r[name] ?? '') && !/^(Text|نص)/i.test(String(r[name])))
    .map((r) => ({ sku: String(r[sku]), name: String(r[name]), category: cat >= 0 ? String(r[cat] ?? '') : '' }));
}

async function fakePlatform(ctx: BrowserContext, w: World) {
  let nextId = 100;
  let result = '';
  // The public login page and its app bundle: never the real site in tests.
  await ctx.route('https://platform.rewaatech.com/', (route) => route.fulfill({ contentType: 'text/html', body: '<script src="main.abc123.js" type="module"></script>' }));
  await ctx.route('https://platform.rewaatech.com/main.*.js', (route) => route.fulfill({
    contentType: 'text/javascript',
    body: w.publicClientId ? `const env={userPoolId:"ap-south-1_E2Epool",clientId:"${w.publicClientId}",x:1};` : 'const env={};',
  }));
  await ctx.route('https://cognito-idp.ap-south-1.amazonaws.com/**', async (route) => {
    const req = route.request();
    const body = req.postDataJSON();
    expect(body.ClientId).toBe(w.publicClientId || 'e2e-client');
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
      w.importBodies.push(b); w.importFiles.push(w.lastFile!);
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
        // Phase 7: a message the tool does not know yet.
        if (r.category === 'قديم') { lines.push(`${r.name},${r.sku},Value is not allowed here,x-${i + 3}`); return; }
        lines.push(`${r.name},${r.sku},,x-${i + 3}`);
        const id = nextId++;
        w.variants.push({ id, productId: id, sku: r.sku, productName: r.name, taxType: 'S', productType: b.type, createdAt: new Date().toISOString() });
      });
      result = '﻿' + lines.join('\r\n');
      return json(route, { importStarted: true });
    }
    if (p === '/api/inventory-service/products/import/progress') return json(route, { processedRows: 999, importResultUrl: 'https://s3.ap-south-1.amazonaws.com/fake-bucket/result.csv' });
    // Phase 6: the "new product" form's requests.
    if (p === '/api/inventory-service/categories') {
      if (m === 'POST') { const c = { id: nextId++, name: req.postDataJSON().name }; w.categories.push(c); return json(route, { data: c }, 201); }
      return json(route, { data: w.categories });
    }
    if (p === '/api/inventory-service/products' && m === 'POST') {
      const b = req.postDataJSON();
      w.posted.push(b);
      const v = b.variants[0];
      if (w.variants.some((x) => x.sku === v.sku)) return json(route, { message: `Sku must be unique: ${v.sku}` }, 400);
      const ids = new Map(w.variants.map((x) => [x.id, x.sku]));
      if ((v.ingredients ?? []).some((x: { ingredientVariantId: number }) => !ids.has(x.ingredientVariantId))) return json(route, { message: 'Something went wrong' }, 500);
      const productId = nextId++; const variantId = nextId++;
      w.variants.push({ id: variantId, productId, sku: v.sku, productName: b.name, productType: 'simple', sourcing: v.sourcing, cost: v.locations[0].cost, createdAt: new Date().toISOString() });
      w.details.set(productId, {
        id: productId, name: b.name, category: w.categories.find((c) => c.id === b.categoryId) ?? null,
        variants: [{ id: variantId, sku: v.sku, sourcing: v.sourcing,
          ingredients: (v.ingredients ?? []).map((x: { ingredientVariantId: number; quantity: number; unit: string }) => ({ productSku: ids.get(x.ingredientVariantId)!, quantity: x.quantity, unit: x.unit })),
          locations: [{ locationId: 1, retailPrice: String(v.locations[0].retailPrice), tax: { code: v.locations[0].taxId === 1 ? 'S' : 'VATEX-SA-OOS' } }] }],
      });
      return json(route, { data: { id: productId, variants: [{ id: variantId }] } }, 201);
    }
    const one = p.match(/^\/api\/inventory-service\/products\/(\d+)$/);
    if (one && m === 'GET') {
      const d = w.details.get(Number(one[1]));
      return d ? json(route, { data: d }) : json(route, { message: 'not found' }, 404);
    }
    if (p === '/api/inventory-service/bulk-update-variants') {
      const b = req.postDataJSON();
      // Like the live platform: every row needs a numeric taxId.
      if (b.products.some((x: { taxId?: unknown }) => typeof x.taxId !== 'number')) return json(route, { message: 'products.0.taxId must be a number conforming to the specified constraints' }, 400);
      w.bulk.push(...b.products);
      for (const x of b.products) for (const d of w.details.values()) for (const v of d.variants) if (v.id === x.productVariantId) v.locations[0].retailPrice = String(x.retailPrice);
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
  await expect(page.getByTestId('what-changed')).toContainText('1 product already');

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
  await expect(note).toHaveValue(/صف واحد رفضتها المنصة/);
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

// ---------------- Phase 6: manufactured products ----------------

function recipeWorkbook(): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['اسم المادة الخام + اسم الوحدة المستخدمة', 'الرقم التعريفي للمنتج (SKU)', 'سعر التكلفة غير شامل الضريبة للوحدة', 'الكمية حسب الوحدة المستخدمة', 'الفئة', 'الضريبة'],
    ['إسبريسو (شوت)', 'RM-1', 1.5, 1, 'خام', 'S'],
    ['حليب (مل)', 'RM-2', 0.01, 1, 'خام', 'S'],      // the account has another cost → reported
    ['شاي (كيس)', 'RM-3', 0.3, 1, 'خام', 'S'],       // new → created
  ]), 'المواد الخام');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['اسم المنتج المجمع', 'رمز المنتج المجمع', 'فئة المنتج', 'سعر البيع', 'الرمز التعريفي للمادة الخام رقم 1', 'مقدار الاستخدام من المادة 1', 'الرمز التعريفي للمادة الخام رقم 2', 'مقدار الاستخدام من المادة 2'],
    ['لاتيه', 'M-1', 'مشروبات ساخنة', 16, 'RM-1', 2, 'RM-2', 200],
    ['شاي', 'M-2', 'مشروبات ساخنة', 5, 'RM-3', null, null, null],   // no quantity → fixed on screen
    ['موكا مثلجة', 'M-3', 'مشروبات باردة', 19, 'RM-1', 1, 'RM-1', 1], // repeated → merged; new category
    ['كابتشينو', 'M-4', 'مشروبات ساخنة', 15, 'RM-1', 2, null, null],  // exists, same recipe → price + tax
    ['فلات وايت', 'M-5', 'مشروبات ساخنة', 17, 'RM-1', 3, null, null], // exists, other recipe → left
  ]), 'المنتج النهائي');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

/** The account before phase 6: RM-1, RM-2 (cost 0.02), M-4 (same recipe), M-5 (other recipe). */
function seedRecipes(w: World) {
  const t0 = '2020-01-01T00:00:00Z';
  w.variants.push(
    { id: 11, productId: 11, sku: 'RM-1', productName: 'إسبريسو', cost: 1.5, sourcing: 'purchased', createdAt: t0 },
    { id: 12, productId: 12, sku: 'RM-2', productName: 'حليب', cost: 0.02, sourcing: 'purchased', createdAt: t0 },
    { id: 14, productId: 14, sku: 'M-4', productName: 'كابتشينو', cost: 3, sourcing: 'produced', createdAt: t0 },
    { id: 15, productId: 15, sku: 'M-5', productName: 'فلات وايت', cost: 3, sourcing: 'produced', createdAt: t0 },
  );
  const loc = (price: number) => [{ locationId: 1, retailPrice: String(price), tax: { code: 'S' } }];
  w.details.set(14, { id: 14, name: 'كابتشينو', category: w.categories[0], variants: [{ id: 14, sku: 'M-4', sourcing: 'produced', ingredients: [{ productSku: 'RM-1', quantity: 2, unit: 'piece' }], locations: loc(12) }] });
  w.details.set(15, { id: 15, name: 'فلات وايت', category: w.categories[0], variants: [{ id: 15, sku: 'M-5', sourcing: 'produced', ingredients: [{ productSku: 'RM-1', quantity: 2, unit: 'piece' }], locations: loc(17) }] });
}

async function toRecipes(page: Page, extId: string, ar = false) {
  if (ar) await page.addInitScript(() => localStorage.setItem('app_lang', 'ar'));
  const app = new AppShell(page);
  await app.goto(`chrome-extension://${extId}/index.html`);
  await app.openToolMatching(ar ? /تجهيز ملف منتجات/ : /Auto Import/);
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'منيو التجربة.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: recipeWorkbook() });
  await expect(page.getByTestId('recipe-step')).toBeVisible({ timeout: 30_000 });
}

async function recipeConnect(page: Page, save = 'Save') {
  await page.getByTestId('recipe-to-plan').click();
  await page.getByTestId('recipe-connect').click();
  await expect(page.getByTestId('rconn-login')).toHaveAttribute('data-state', 'error');
  await page.locator('#recipe-client-id').fill('e2e-client');
  await page.getByRole('button', { name: save, exact: true }).click();
  await expect(page.getByTestId('rconn-products')).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
}

test('phase 6: recipes are checked, fixed, created one by one, matched and noted', async ({ ctx, extId, world }) => {
  seedRecipes(world);
  const zohoTab = await ctx.newPage();
  await zohoTab.goto(TASK_URL);
  const page = await ctx.newPage();
  await toRecipes(page, extId);

  // A. The layout and the checks; the two fixes clear the blocking errors.
  await expect(page.getByTestId('recipe-layout')).toContainText('المنتج النهائي');
  await expect(page.getByTestId('issue-no-qty')).toBeVisible();
  await expect(page.getByTestId('issue-dup-ing')).toBeVisible();
  await page.getByTestId('fix-qty-M-2-0').fill('1');
  await page.getByTestId('fix-merge').click();
  await expect(page.getByTestId('issue-no-qty')).toHaveCount(0);
  await expect(page.getByTestId('issue-dup-ing')).toHaveCount(0);

  // B. Connect and plan: 1 new raw, 1 new category, 2 existing, 1 cost difference; VAT → S.
  await recipeConnect(page);
  await expect(page.getByTestId('plan-raws')).toContainText('1 of 3');
  await expect(page.getByTestId('plan-cats')).toContainText('مشروبات باردة');
  await expect(page.getByTestId('plan-existing')).toContainText('2 manufactured');
  await expect(page.getByTestId('plan-costdiff')).toContainText('1 raw');
  await expect(page.getByTestId('recipe-dry')).toBeChecked();
  await page.getByTestId('recipe-dry').uncheck();
  await page.getByTestId('recipe-first').uncheck();
  await page.getByTestId('recipe-start').click();

  // C. Result.
  await expect(page.getByTestId('recipe-note')).toBeVisible({ timeout: 60_000 });
  const posted = world.posted.map((b) => (b.variants as { sku: string; sourcing: string }[])[0]).map((v) => `${v.sku}:${v.sourcing}`);
  expect(posted).toEqual(['RM-3:purchased', 'M-1:produced', 'M-2:produced', 'M-3:produced']);
  const m3 = world.posted[3];
  expect(m3.categoryId).toBe(world.categories.find((c) => c.name === 'مشروبات باردة')!.id);
  expect((m3.variants as { ingredients: unknown[] }[])[0].ingredients).toEqual([{ ingredientVariantId: 11, quantity: 2, unit: 'piece', yieldPercentage: 100 }]);
  expect(world.bulk).toEqual([{ productVariantId: 14, retailPrice: 15, taxId: 1 }]);
  await expect(page.getByTestId('recipe-left')).toContainText('M-5');
  await expect(page.getByTestId('recipe-match')).toContainText('4/4');
  const note = page.getByTestId('recipe-note-text');
  await expect(note).toHaveValue(/⚠️ رفع المنتجات المصنّعة – يحتاج مراجعة/);
  await expect(note).toHaveValue(/منتج واحد موجود في الحساب بوصفة مختلفة/);
  await expect(note).toHaveValue(/مادة خام واحدة تكلفتها في الملف تختلف عن الحساب/);
  await expect(note).toHaveValue(/منتجات مصنّعة بالوصفات: 3 من 3/);
  const [report] = await Promise.all([page.waitForEvent('download'), page.getByTestId('recipe-report').click()]);
  const wb = XLSX.read(await (await import('node:fs/promises')).readFile(await report.path()), { type: 'buffer' });
  expect(wb.SheetNames).toEqual(['الملخص', 'مقارنة المنتجات', 'مقارنة المكونات', 'ما تغيّر']);

  await page.getByTestId('recipe-post').click();
  await expect(page.getByTestId('recipe-post')).toHaveText('Note added ✓');
  expect(world.notes).toHaveLength(1);
  expect(world.notes[0].title).toBe('رفع المنتجات المصنّعة');
  expect(world.notes[0].attachments[0]).toMatch(/^manufactured-report-T-1042-/);

  // Re-running is safe: the account is read again, nothing new is created.
  await page.getByRole('button', { name: 'Back' }).last().click();
  await expect(page.getByTestId('plan-create')).toContainText('0 new');
});

test('phase 6: a dry run reads and writes nothing; first-N creates only N', async ({ ctx, extId, world }) => {
  seedRecipes(world);
  const zohoTab = await ctx.newPage();
  await zohoTab.goto(TASK_URL);
  const page = await ctx.newPage();
  await toRecipes(page, extId);
  await page.getByTestId('fix-qty-M-2-0').fill('1');
  await page.getByTestId('fix-merge').click();
  await recipeConnect(page);
  await page.getByTestId('recipe-start').click();
  await expect(page.getByTestId('recipe-note')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('recipe-note-text')).toHaveValue(/^🧪 رفع المنتجات المصنّعة – تجربة فقط/);
  await expect(page.getByTestId('recipe-post')).toHaveCount(0);
  expect(world.posted).toEqual([]);
  expect(world.bulk).toEqual([]);
  expect(world.categories).toHaveLength(1);

  // First 1 only, for real.
  await page.getByRole('button', { name: 'Back' }).last().click();
  await page.getByTestId('recipe-dry').uncheck();
  await page.getByTestId('recipe-first-n').fill('1');
  await page.getByTestId('recipe-start').click();
  await expect(page.getByTestId('recipe-note')).toBeVisible({ timeout: 30_000 });
  expect(world.posted.map((b) => (b.variants as { sku: string }[])[0].sku)).toEqual(['M-1']);
});

test('phase 6: screenshots (Arabic)', async ({ ctx, extId, world }) => {
  test.skip(!process.env.SHOTS, 'only with SHOTS=<dir>');
  const dir = process.env.SHOTS!;
  seedRecipes(world);
  const zohoTab = await ctx.newPage();
  await zohoTab.goto(TASK_URL);
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1400, height: 1500 });
  await toRecipes(page, extId, true);
  await page.getByTestId('recipe-table').locator('tbody tr').first().click();
  await page.screenshot({ path: path.join(dir, 'real6-a.png'), fullPage: true });
  await page.getByTestId('fix-qty-M-2-0').fill('1');
  await page.getByTestId('fix-merge').click();
  await recipeConnect(page, 'حفظ');
  await page.getByTestId('recipe-dry').uncheck();
  await page.getByTestId('recipe-first').uncheck();
  await page.screenshot({ path: path.join(dir, 'real6-b.png'), fullPage: true });
  await page.getByTestId('recipe-start').click();
  await expect(page.getByTestId('recipe-note')).toBeVisible({ timeout: 60_000 });
  await page.setViewportSize({ width: 1400, height: 1900 });
  await page.screenshot({ path: path.join(dir, 'real6-c.png'), fullPage: true });
});

const readDownload = async (d: Download) => readFileSync((await d.path())!, 'utf8');

// ----- Phase 7: learning from the rejected rows ---------------------------------------------

function learnWorkbook(sku: string): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['اسم المنتج', 'SKU', 'سعر البيع', 'التكلفة', 'التصنيف'],
    ['عصير برتقال', `${sku}-1`, 7, 2, 'مشروبات'],
    ['عصير تفاح', `${sku}-2`, 7, 2, 'قديم'],     // the platform rejects it: "Value is not allowed here"
    ['عصير مانجو', `${sku}-3`, 8, 2, 'قديم'],
  ]), 'Products');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

async function learnUpload(page: Page, extId: string, file: Buffer, name: string, ar = false) {
  if (ar) await page.addInitScript(() => localStorage.setItem('app_lang', 'ar'));
  const app = new AppShell(page);
  await app.goto(`chrome-extension://${extId}/index.html`);
  await app.openToolMatching(ar ? /تجهيز ملف منتجات/ : /Auto Import/);
  await page.locator('input[type="file"]').first().setInputFiles({ name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: file });
  await expect(page.getByTestId('auto-import')).toBeVisible({ timeout: 30_000 });
}

async function connectAndUpload(page: Page, save = 'Save') {
  await page.getByTestId('connect').click();
  // The client id is asked only the first time (it is kept in the extension).
  const ask = page.getByLabel(/client ID/i);
  const done = page.locator('[data-testid="conn-products"][data-state="done"]');
  await expect(ask.or(done)).toBeVisible({ timeout: 30_000 });
  if (await ask.isVisible()) {
    await ask.fill('e2e-client');
    await page.getByRole('button', { name: save }).click();
  }
  await expect(page.getByTestId('conn-products')).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
  await page.getByTestId('to-plan').click();
  await page.getByTestId('dry-run').uncheck();
  await page.getByTestId('delete-no').click();
  await page.getByTestId('open-confirm').click();
  await page.getByTestId('start-upload').click();
  await expect(page.getByTestId('zoho-note')).toBeVisible({ timeout: 60_000 });
}

test('phase 7: the tool learns a new rejection, fixes the re-upload and the next file', async ({ ctx, extId, world }) => {
  const zohoTab = await ctx.newPage();
  await zohoTab.goto(TASK_URL);
  const page = await ctx.newPage();

  // 1. First file: 2 rows rejected with a message the tool does not know.
  await learnUpload(page, extId, learnWorkbook('J'), 'juice-1.xlsx');
  await page.getByTestId('phase-4').click();
  await page.getByTestId('output-tab-c').click();
  await page.getByTestId('to-phase-5').click();
  await connectAndUpload(page);
  const groups = page.getByTestId('learn-groups');
  await expect(groups).toContainText('Value is not allowed here');
  await expect(page.getByTestId('learn-group-0')).toHaveAttribute('data-status', 'new');

  // 2. Teach it: the tool finds the column (category) itself; replace "قديم" → "مشروبات".
  await page.getByTestId('teach-0').click();
  await expect(page.getByTestId('teach-field')).toHaveValue('category');
  await expect(page.getByTestId('teach-save')).toBeDisabled();
  await page.getByTestId('teach-map-0').fill('مشروبات');
  await page.getByTestId('teach-explain').fill('التصنيف "قديم" ما عاد مسموح — صار مشروبات');
  await page.getByTestId('teach-save').click();
  await expect(page.getByTestId('learn-group-0')).toHaveAttribute('data-status', 'known');
  await expect(page.getByTestId('note-text')).toHaveValue(/• قاعدة جديدة: .*قديم ← مشروبات/);

  // 3. The re-upload is filled from the rule; both rows go through.
  await page.getByTestId('fix-rejected').click();
  await expect(page.getByTestId('fix-autofilled')).toContainText('2');
  await page.getByRole('button', { name: 'Upload the fixed rows' }).click();
  await expect(page.getByTestId('rejected')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId('note-text')).toHaveValue(/• المرفوض أول مرة: 2 – انصلح وأعيد رفعه 2 \(نجح 2\)/);
  expect(world.variants.filter((v) => v.sku.startsWith('J-')).map((v) => v.sku).sort()).toEqual(['J-1', 'J-2', 'J-3']);

  // 4. The next file (another client, same problem): fixed in phase 3, before the upload.
  const next = await ctx.newPage();
  await learnUpload(next, extId, learnWorkbook('K'), 'juice-2.xlsx');
  await next.getByTestId('phase-3').click();
  const learned = next.getByTestId('review-learned');
  await expect(learned).toContainText('التصنيف "قديم" ما عاد مسموح');
  await expect(learned).toContainText('2');
  await next.getByTestId('phase-4').click();
  await next.getByTestId('output-tab-c').click();
  await next.getByTestId('to-phase-5').click();
  await connectAndUpload(next);
  await expect(next.getByTestId('rejected')).toHaveCount(0);
  expect(world.variants.filter((v) => v.sku.startsWith('K-')).length).toBe(3);

  // 5. "What the tool learned": the rule, its counts, the rate; export / import.
  const app = new AppShell(next);
  await app.openToolMatching(/What the tool learned|ما تعلّمته/);
  const lp = next.getByTestId('learning-page');
  await expect(lp).toBeVisible();
  await expect(next.getByTestId('learning-rules')).toContainText('Value is not allowed here');
  await expect(next.getByTestId('learning-rate')).toContainText('→');
  const [dl] = await Promise.all([next.waitForEvent('download'), next.getByTestId('learning-export').click()]);
  const json = await readDownload(dl);
  expect(json).toContain('rewaa-helper-rules');
  expect(json).not.toContain('عصير'); // no client products in the shared file
  const ruleRow = next.locator('[data-testid^="rule-r"]').first();
  const id = (await ruleRow.getAttribute('data-testid'))!.slice(5);
  await next.getByTestId(`rule-delete-${id}`).click();
  await expect(next.locator('[data-testid^="rule-r"]')).toHaveCount(0);
  await next.getByTestId('learning-import').setInputFiles({ name: 'rules.json', mimeType: 'application/json', buffer: Buffer.from(json) });
  await expect(next.locator('[data-testid^="rule-r"]')).toHaveCount(1);
});

test('phase 7: screenshots (Arabic)', async ({ ctx, extId }) => {
  test.skip(!process.env.SHOTS, 'only with SHOTS=<dir>');
  const dir = process.env.SHOTS!;
  const zohoTab = await ctx.newPage();
  await zohoTab.goto(TASK_URL);
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1400, height: 1500 });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['اسم المنتج', 'SKU', 'سعر البيع', 'التكلفة', 'التصنيف'],
    ['عصير برتقال', 'S-1', 7, 2, 'مشروبات'], ['عصير تفاح', 'S-2', 7, 2, 'قديم'], ['عصير مانجو', 'S-3', 8, 2, 'قديم'],
    ['قهوة', 'C-1', 9, 3, 'مشروبات'],
  ]), 'Products');
  await learnUpload(page, extId, Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })), 'juice.xlsx', true);
  await page.getByTestId('phase-4').click();
  await page.getByTestId('output-tab-c').click();
  await page.getByTestId('to-phase-5').click();
  await connectAndUpload(page, 'حفظ');
  await page.getByTestId('teach-0').click();
  await page.getByTestId('teach-map-0').fill('مشروبات');
  await page.getByTestId('teach-explain').fill('التصنيف "قديم" ما عاد مسموح — صار مشروبات');
  await page.getByTestId('rejected').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(dir, 'real7-a.png'), fullPage: true });
  await page.getByTestId('teach-save').click();
  await page.getByTestId('fix-rejected').click();
  await page.getByTestId('fix-panel').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(dir, 'real7-a2.png'), fullPage: true });

  const next = await ctx.newPage();
  await next.setViewportSize({ width: 1400, height: 1300 });
  await learnUpload(next, extId, learnWorkbook('Q'), 'juice-2.xlsx', true);
  await next.getByTestId('phase-3').click();
  await expect(next.getByTestId('review-learned')).toBeVisible();
  await next.screenshot({ path: path.join(dir, 'real7-b.png'), fullPage: true });
  const app = new AppShell(next);
  await app.openToolMatching(/ما تعلّمته الأداة/);
  await expect(next.getByTestId('learning-page')).toBeVisible();
  await next.screenshot({ path: path.join(dir, 'real7-c.png'), fullPage: true });
});

// ===== Phase 1: the account first, then the file (a merchant with two branches) =====

function branchWorkbook(): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['اسم المنتج', 'SKU', 'سعر البيع', 'التكلفة', 'التصنيف', 'الكمية', 'سعر فرع العليا'],
    ['شاي', 'P-1', 5, 2, 'مشروبات', 10, 6],
    ['حليب', 'P-2', 7, 3, 'مشروبات', 4, 8],
  ]), 'Products');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

test('phase 1: account first — branches, which branch, prices per branch, the import request', async ({ ctx, extId, world }) => {
  const zohoTab = await ctx.newPage();
  await zohoTab.goto(TASK_URL);
  const page = await ctx.newPage();
  const app = new AppShell(page);
  await app.goto(`chrome-extension://${extId}/index.html`);
  await app.openToolMatching(/Auto Import/);

  // Phase 1 before any file: read the account (the client id is asked once).
  await expect(page.getByTestId('account-step')).toBeVisible();
  await page.getByTestId('account-connect').click();
  await expect(page.getByTestId('account-error')).toBeVisible({ timeout: 30_000 });
  await page.getByLabel('Platform login client id').fill('e2e-client');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('account-ready')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('account-k-branches')).toHaveText('2');
  await expect(page.getByTestId('account-same-prices')).toBeChecked();
  await page.getByTestId('account-same-prices').uncheck();
  await expect(page.getByTestId('account-upload-file')).toBeVisible();

  // The file: one quantity column (whose branch?) and a price column named after a branch.
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'branches.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: branchWorkbook() });
  await expect(page.getByTestId('auto-import')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('phase-1')).toContainText('2 branches');
  await expect(page.getByTestId('phase-3')).toBeDisabled();
  await page.getByTestId('step-b').click();
  await expect(page.getByTestId('map-branch-6')).toHaveValue('1'); // "سعر فرع العليا" → فرع العليا
  // The main price column, then the quantity column: asked one by one.
  await expect(page.getByTestId('branch-ask')).toContainText('سعر البيع');
  await page.getByTestId('branch-pick-0').click();
  await expect(page.getByTestId('branch-ask')).toContainText('الكمية');
  await expect(page.getByTestId('phase-3')).toBeDisabled();
  await page.getByTestId('branch-pick-1').click();
  await expect(page.getByTestId('branch-ask')).toHaveCount(0);

  // Phases 4 and 5: the upload uses the account read in phase 1.
  await page.getByTestId('phase-4').click();
  await expect(page.getByTestId('output-step')).toBeVisible();
  await page.getByTestId('output-tab-c').click();
  await page.getByTestId('to-phase-5').click();
  await expect(page.getByTestId('upload-step')).toBeVisible();
  await expect(page.getByTestId('conn-products')).toHaveAttribute('data-state', 'done');
  await page.getByTestId('to-plan').click();
  await page.getByTestId('dry-run').uncheck();
  await page.getByTestId('delete-no').click();
  await page.getByTestId('open-confirm').click();
  await page.getByTestId('start-upload').click();
  await expect(page.getByTestId('zoho-note')).toBeVisible({ timeout: 60_000 });

  // Prices per branch: every location, allSelect / allSamePrice off (as Rewaa's MIMS sends).
  expect(world.importBodies[0]).toMatchObject({ type: 'simple', locationArray: [1, 2], allSelect: false, allSamePrice: false });
  const file = XLSX.read(world.importFiles[0], { type: 'buffer' });
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(file.Sheets[file.SheetNames[0]], { header: 1, defval: null });
  const h = aoa[0] as string[];
  const row = aoa.slice(2).find((r) => r[h.indexOf('Product SKU')] === 'P-1')!;
  const v = (x: string) => row[h.indexOf(x)];
  expect(h).not.toContain('Retail Price');
  expect(h.filter((x) => x === 'Cost')).toHaveLength(1);
  expect(v('HQ Retail Price')).toBe(5);
  expect(v('فرع العليا Retail Price')).toBe(6);
  expect(v('HQ Quantity')).toBeNull();
  expect(v('فرع العليا Quantity')).toBe(10);
  expect(v('Cost')).toBe(2);
});

test('phase 1: the client id comes from the platform\'s public page — nothing to paste', async ({ ctx, extId, world }) => {
  world.publicClientId = 'e2eclientpublicpageid0000';
  const zohoTab = await ctx.newPage();
  await zohoTab.goto(TASK_URL);
  const page = await ctx.newPage();
  const app = new AppShell(page);
  await app.goto(`chrome-extension://${extId}/index.html`);
  await app.openToolMatching(/Auto Import/);
  await page.getByTestId('account-connect').click();
  await expect(page.getByTestId('account-ready')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('account-error')).toHaveCount(0);
});

test('the sidebar shows the installed extension version', async ({ ctx, extId }) => {
  const page = await ctx.newPage();
  const app = new AppShell(page);
  await app.goto(`chrome-extension://${extId}/index.html`);
  const manifest = JSON.parse(readFileSync(path.join(EXT, 'manifest.json'), 'utf8')) as { version: string };
  await expect(page.getByTestId('extension-version')).toHaveText(`v${manifest.version}`);
});

test('OCR inside the extension: extract, then Send to Auto Import opens it on the same file', async ({ ctx, extId }) => {
  test.setTimeout(120_000);
  // Gemini is a fake too: the extraction (streamed) and the price double-check (plain).
  const rows = [
    { Category: 'Appetizers | مقبلات', 'Product Name': 'Hummus | حمص', 'Retail Price': 9, Type: 'Simple', 'Product SKU': 'OCR-1001' },
    { Category: 'Appetizers | مقبلات', 'Product Name': 'Falafel | فلافل', 'Retail Price': 7, Type: 'Simple', 'Product SKU': 'OCR-1002' },
  ];
  const answer = (text: string) => ({ candidates: [{ index: 0, finishReason: 'STOP', content: { role: 'model', parts: [{ text }] } }] });
  await ctx.route(/generativelanguage\.googleapis\.com/, (route) => route.request().url().includes('streamGenerateContent')
    ? route.fulfill({ status: 200, contentType: 'text/event-stream', body: `data: ${JSON.stringify(answer(JSON.stringify(rows)))}\r\n\r\n` })
    : json(route, answer(JSON.stringify([{ name: 'حمص', price: 9 }, { name: 'فلافل', price: 7 }]))));
  const page = await ctx.newPage();
  const app = new AppShell(page);
  await app.goto(`chrome-extension://${extId}/index.html`); // stores a placeholder Gemini key, as a user would once
  await app.openToolMatching(/OCR Extraction/);
  await page.locator('input[type="file"][accept*=".docx"]').setInputFiles({ name: 'menu-1.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64') });
  await page.getByRole('button', { name: /Start Extraction/i }).click();
  await page.getByTestId('ocr-send-to-import').click({ timeout: 60_000 });
  await expect(page.getByTestId('ocr-origin')).toContainText('2 products');
  await expect(page.getByTestId('sheet-card-0')).toContainText('Rewaa Simple Products');
});

test('phase 1: screenshots (Arabic)', async ({ ctx, extId }) => {
  test.skip(!process.env.SHOTS, 'only with SHOTS=<dir>');
  const dir = process.env.SHOTS!;
  const zohoTab = await ctx.newPage();
  await zohoTab.goto(TASK_URL);
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('app_lang', 'ar'));
  const app = new AppShell(page);
  await app.goto(`chrome-extension://${extId}/index.html`);
  await app.openToolMatching(/تجهيز ملف منتجات/);
  await page.setViewportSize({ width: 1400, height: 1100 });
  await page.screenshot({ path: path.join(dir, 'real-acct-a.png'), fullPage: true });
  await page.getByTestId('account-connect').click();
  await expect(page.getByTestId('account-error')).toBeVisible({ timeout: 30_000 });
  await page.getByLabel('معرّف تسجيل الدخول للمنصة (Client ID)').fill('e2e-client');
  await page.getByRole('button', { name: 'حفظ' }).click();
  await expect(page.getByTestId('account-ready')).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: path.join(dir, 'real-acct-b.png'), fullPage: true });
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'مطعم الفروع.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: branchWorkbook() });
  await expect(page.getByTestId('auto-import')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('step-b').click();
  await expect(page.getByTestId('branch-ask')).toBeVisible();
  await page.getByTestId('phase-stepper').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(dir, 'real-acct-c.png'), fullPage: true });
  await page.getByTestId('phase-1').click();
  await page.getByTestId('account-same-prices').uncheck();
  await page.getByTestId('phase-2').click();
  await page.getByTestId('step-b').click();
  await page.getByTestId('branch-pick-0').click();
  await page.getByTestId('branch-pick-1').click();
  await page.getByTestId('phase-stepper').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(dir, 'real-acct-d.png'), fullPage: true });
});
