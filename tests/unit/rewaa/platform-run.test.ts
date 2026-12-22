import { describe, expect, it } from 'vitest';
import { Platform, loginWithLink, adminBacklink, PlatformError, type Variant } from '../../../services/rewaa/platform';
import { runUpload, dryRunUpload, addedRows, type RunEvent } from '../../../services/rewaa/runUpload';
import { planUpload, matchExisting, NO_CHOICES } from '../../../utils/core/upload';
import type { OutputFile } from '../../../utils/core/output';
import { QUICK_SIMPLE_AR_HEADERS } from '../../../utils/core/templates';

// A fake platform — synthetic data only, no network.
const b64url = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const LINK = `https://platform.rewaatech.com/magic-link-login?code=${b64url({ alg: 'none' })}.${b64url({ email: 'owner@demo.test', exp: 4102444800 })}.x`;

interface Fake {
  variants: Variant[];
  vat: string;
  taxId: number;
  rejectSkus: string[];
  calls: string[];
  uploads: number;
}

function fakeFetch(s: Fake): typeof fetch {
  let lastImport = 0;
  const json = (body: unknown, status = 200) => new Response(body === undefined ? '' : JSON.stringify(body), { status });
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    s.calls.push(`${method} ${url.replace(/^https:\/\/[^/]+/, '').split('?')[0]}`);
    if (url.includes('cognito-idp')) {
      const target = String((init?.headers as Record<string, string>)['X-Amz-Target']);
      if (target.endsWith('InitiateAuth')) return json({ Session: 'sess', ChallengeParameters: { USERNAME: 'u-1' } });
      expect(body.ChallengeResponses.ANSWER).toContain('.');
      return json({ AuthenticationResult: { IdToken: 'tok' } });
    }
    if (url.startsWith('https://s3.test/')) { s.uploads++; return new Response('', { status: 200 }); }
    if (url.startsWith('https://result.test/')) {
      const lines = ['Product Name,SKU,errors,rowId'];
      s.rejectSkus.forEach((k, i) => lines.push(`x,${k},Category not found,id-${i + 2}`));
      return new Response(lines.join('\n'));
    }
    const path = url.replace('https://platform.rewaatech.com', '').split('?')[0];
    if (path === '/api/nucleus/merchants/overview') {
      if (method === 'PATCH') s.vat = body.vatNumber;
      return json({ vatNumber: s.vat });
    }
    if (path === '/api/nucleus/merchants') return json({ id: 77 });
    if (path === '/api/pulse/tax') return json([{ id: 1, code: 'S', rate: 15 }, { id: 2, code: 'VATEX-SA-OOS', rate: 0 }]);
    if (path.startsWith('/api/pulse/settings/group/tax-configuration')) {
      if (method === 'PUT') s.taxId = body.value.taxId;
      return json({ data: [{ value: { taxId: s.taxId, other: 1 } }] });
    }
    if (path === '/api/inventory-service/variants/v2') {
      const q = new URL(url).searchParams;
      const filters = q.get('filters');
      const since = filters ? new Date(JSON.parse(filters).createdAt[0].value[0]) : null;
      const list = s.variants.filter((v) => !since || new Date(v.createdAt ?? 0) >= since);
      const off = Number(q.get('offset')); const lim = Number(q.get('limit'));
      return json({ data: list.slice(off, off + lim), meta: { total: list.length } });
    }
    if (path === '/api/inventory-service/products' && method === 'DELETE') {
      s.variants = s.variants.filter((v) => !body.ids.includes(v.productId));
      return json({});
    }
    if (path === '/api/requestImageUploadURL') return json('https://s3.test/put');
    if (path === '/api/inventory-service/products/import') { lastImport = body.expect ?? 0; return json({ importStarted: true }); }
    if (path === '/api/inventory-service/products/import/progress') {
      return json({ processedRows: 999, importResultUrl: 'https://result.test/r.csv' });
    }
    if (path === '/api/inventory-service/bulk-update-variants') {
      if (body.products.some((x: { taxId?: unknown }) => typeof x.taxId !== 'number')) return json({ message: 'products.0.taxId must be a number' }, 400);
      return json({ successCount: body.products.length, errors: [] });
    }
    void lastImport;
    return json({ message: 'not found' }, 404);
  }) as typeof fetch;
}

const quick = (skus: string[]): OutputFile => ({
  kind: 'simple', template: 'quick-simple-ar', fileName: 'x_بسيط_Quick.xlsx', sheetName: 'AR - Product Upload',
  headers: [...QUICK_SIMPLE_AR_HEADERS], above: [], below: [],
  rows: skus.map((k, i) => ['منتج ' + i, k, null, null, null, null, 'S', 10 + i, null, null, null, null, null, null, null]),
  marks: skus.map(() => []), source: skus.map((_, i) => i), products: skus.length, missingIngredients: [], droppedSubcategories: false,
});

const fake = (p: Partial<Fake> = {}): Fake => ({ variants: [], vat: '', taxId: 2, rejectSkus: [], calls: [], uploads: 0, ...p });
const noSleep = () => Promise.resolve();

describe('login', () => {
  it('magic link → token; the link email must be the task email', async () => {
    const s = fake();
    const p = await loginWithLink(LINK, 'Owner@demo.test', 'client', fakeFetch(s));
    expect(p).toBeInstanceOf(Platform);
    await expect(loginWithLink(LINK, 'other@demo.test', 'client', fakeFetch(s))).rejects.toThrow('email-mismatch');
    await expect(loginWithLink(LINK, 'owner@demo.test', '', fakeFetch(s))).rejects.toThrow('no-client-id');
  });
});

describe('admin backlink', () => {
  it('extends access when needed and returns the link', async () => {
    const calls: string[] = [];
    let accessible = false;
    const f = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u); calls.push(`${init?.method} ${url.split('/nucleus/admin')[1]}`);
      if (url.includes('/accounts?')) return new Response(JSON.stringify({ data: [{ email: 'owner@demo.test' }] }));
      if (url.endsWith('/config')) return new Response(JSON.stringify({ isAccessible: accessible, accessExpiryDate: '2026-01-01' }));
      if (url.endsWith('/extend')) { accessible = true; return new Response('{}'); }
      return new Response(JSON.stringify({ link: LINK }));
    }) as typeof fetch;
    expect(await adminBacklink('owner@demo.test', 'admin-tok', f)).toBe(LINK);
    expect(calls.some((c) => c.includes('/extend'))).toBe(true);
  });

  it('reopens access for 30 days from today, however long ago it expired (the extension counts from the old date)', async () => {
    const DAY = 86_400_000;
    for (const ago of [5, 240, 400]) {
      let expiry = Date.now() - ago * DAY;
      const f = (async (u: RequestInfo | URL, init?: RequestInit) => {
        const url = String(u);
        if (url.includes('/accounts?')) return new Response(JSON.stringify({ data: [{ email: 'owner@demo.test' }] }));
        if (url.endsWith('/config')) return new Response(JSON.stringify({ isAccessible: expiry > Date.now(), accessExpiryDate: new Date(expiry).toISOString() }));
        if (url.endsWith('/extend')) { expiry += JSON.parse(String(init?.body)).extensionDays * DAY; return new Response('{}'); }
        return new Response(JSON.stringify({ link: LINK }));
      }) as typeof fetch;
      await adminBacklink('owner@demo.test', 'admin-tok', f);
      const days = (expiry - Date.now()) / DAY;
      expect(days).toBeGreaterThan(29);
      expect(days).toBeLessThanOrEqual(31);
    }
  });
});

describe('runUpload', () => {
  const run = async (s: Fake, files: OutputFile[], choices = NO_CHOICES, vat = '', taxChange = true) => {
    const platform = new Platform('tok', fakeFetch(s), noSleep);
    const matches = matchExisting(files, s.variants.map((v) => ({ id: v.id, sku: v.sku ?? '', name: v.productName ?? '', price: v.retailPrice ?? null })));
    const plan = planUpload({ files, matches, accountProducts: s.variants.length, choices, taxChange, taxReady: true, checksBlocked: false });
    const events: RunEvent[] = [];
    // The fake creates the variants when the import runs.
    const orig = platform.importFile.bind(platform);
    platform.importFile = async (bytes, kind, n, m, cb) => {
      const r = await orig(bytes, kind, n, m, cb);
      const f = plan.steps.find((x) => x.kind === kind)!.file!;
      for (const row of f.rows) {
        if (s.rejectSkus.includes(String(row[1]))) continue;
        s.variants.push({ id: s.variants.length + 1, productId: s.variants.length + 1, sku: String(row[1]), productName: String(row[0]), taxType: 'S', createdAt: new Date().toISOString() });
      }
      return r;
    };
    const out = await runUpload({ platform, plan, existing: choices.existing, before: s.variants.length, vat, platformVat: s.vat, bytesOf: () => new Uint8Array([1]), onEvent: (e) => events.push(e) });
    return { out, events, plan };
  };

  it('new VAT account: sets number and tax S, imports, verifies', async () => {
    const s = fake();
    const { out, events } = await run(s, [quick(['A-1', 'A-2'])], NO_CHOICES, '300000000000003');
    expect(s.vat).toBe('300000000000003');
    expect(s.taxId).toBe(1);
    expect(s.uploads).toBe(1);
    expect(out.result.outcome).toBe('ok');
    expect(out.result.tax).toMatchObject({ vat: '300000000000003', settings: 'set', numberAdded: true });
    expect(out.result.products).toMatchObject({ mode: 'new', created: 2, simple: 2, verify: true, total: 2 });
    expect(out.added).toHaveLength(2);
    expect(events.some((e) => e.step === 'simple' && e.state === 'done')).toBe(true);
    expect(addedRows(out.added)).toHaveLength(3);
  });

  it('rejected rows → flag, listed with their kind', async () => {
    const s = fake({ rejectSkus: ['A-2'] });
    const { out } = await run(s, [quick(['A-1', 'A-2'])], NO_CHOICES, '300000000000003');
    expect(out.result.outcome).toBe('flag');
    expect(out.rejected).toEqual([expect.objectContaining({ kind: 'simple', sku: 'A-2', message: 'Category not found', row: 2 })]);
    expect(out.result.products).toMatchObject({ created: 1, fileRows: 2, verify: true });
  });

  it('VAT on the task differs from the platform → tax untouched, flag', async () => {
    const s = fake({ vat: '311111111111113', taxId: 1 });
    const { out } = await run(s, [quick(['A-1'])], NO_CHOICES, '300000000000003');
    expect(s.vat).toBe('311111111111113');
    expect(out.result.outcome).toBe('flag');
    expect(out.result.problems[0]).toContain('يختلف');
  });

  it('delete-all: removes the old products first', async () => {
    const s = fake({ variants: [{ id: 1, productId: 1, sku: 'OLD', productName: 'قديم', createdAt: '2020-01-01' }] });
    const { out } = await run(s, [quick(['A-1'])], { existing: null, deleteAll: true }, '300000000000003');
    expect(s.calls).toContain('DELETE /api/inventory-service/products');
    expect(s.variants.map((v) => v.sku)).toEqual(['A-1']);
    expect(out.result.products?.mode).toBe('delete');
  });

  it('keep + update existing: bulk update, not imported again', async () => {
    const s = fake({ variants: [{ id: 5, productId: 5, sku: 'A-1', productName: 'منتج 0', retailPrice: 9, createdAt: '2020-01-01' }] });
    const { out } = await run(s, [quick(['A-1', 'A-2'])], { existing: 'update', deleteAll: false }, '300000000000003');
    expect(s.calls).toContain('POST /api/inventory-service/bulk-update-variants');
    expect(out.result.products).toMatchObject({ mode: 'keep', created: 1, updated: 1 });
    expect(out.result.existing).toEqual({ count: 1, action: 'update' });
  });

  it('update without any tax code → that product is reported, not sent', async () => {
    const s = fake({ variants: [{ id: 5, productId: 5, sku: 'A-1', productName: 'منتج 0', createdAt: '2020-01-01' }] });
    const f = quick(['A-1']);
    f.rows[0][6] = null;
    const { out } = await run(s, [f], { existing: 'update', deleteAll: false }, '300000000000003');
    expect(out.rejected).toEqual([expect.objectContaining({ kind: 'update', sku: 'A-1', message: 'no tax code for this product' })]);
    expect(s.calls).not.toContain('POST /api/inventory-service/bulk-update-variants');
  });

  it('no-tax account: OOS setting, existing products moved to OOS', async () => {
    const s = fake({ taxId: 1, variants: [{ id: 5, productId: 5, sku: 'OLD', taxType: 'S', createdAt: '2020-01-01' }] });
    const { out } = await run(s, [quick(['A-1'])], { existing: null, deleteAll: false }, '');
    expect(s.taxId).toBe(2);
    expect(out.result.tax).toMatchObject({ settings: 'set', productTaxChanged: 2 });
  });

  it('a failing step stops the rest', async () => {
    const s = fake();
    const platform = new Platform('tok', fakeFetch(s), noSleep);
    platform.importFile = async () => { throw new PlatformError('boom'); };
    const files = [quick(['A-1'])];
    const plan = planUpload({ files, matches: [], accountProducts: 0, choices: NO_CHOICES, taxChange: false, taxReady: true, checksBlocked: false });
    const events: RunEvent[] = [];
    const out = await runUpload({ platform, plan, existing: null, before: 0, vat: '3', platformVat: '', bytesOf: () => new Uint8Array(), onEvent: (e) => events.push(e) });
    expect(out.result.outcome).toBe('error');
    expect(events.find((e) => e.state === 'error')?.message).toBe('boom');
  });
});

describe('dryRunUpload', () => {
  it('only reads: no PATCH / PUT / DELETE / import, and says what it would do', async () => {
    const s = fake({ taxId: 2, variants: [{ id: 5, productId: 5, sku: 'A-1', productName: 'منتج 0', taxType: 'S', createdAt: '2020-01-01' }] });
    const platform = new Platform('tok', fakeFetch(s), noSleep);
    const files = [quick(['A-1', 'A-2'])];
    const matches = matchExisting(files, [{ id: 5, sku: 'A-1', name: 'منتج 0', taxType: 'S' }]);
    const plan = planUpload({ files, matches, accountProducts: 1, choices: { existing: 'update', deleteAll: false }, taxChange: true, taxReady: true, checksBlocked: false });
    const out = await dryRunUpload({ platform, plan, existing: 'update', before: 1, vat: '300000000000003', platformVat: '', bytesOf: () => new Uint8Array(), onEvent: () => {} });
    expect(s.calls.filter((c) => !c.startsWith('GET'))).toEqual([]);
    expect(s.vat).toBe('');
    expect(out.result.dry).toBe(true);
    expect(out.result.dryLines).toEqual([
      '🧪 الرقم الضريبي: كان سيتم ضبطه على المنصة ← 300000000000003',
      '🧪 الضريبة: كانت ستتغير من "فارغ" ← ضريبة القيمة المضافة',
      '🧪 كان سيتم رفع x_بسيط_Quick.xlsx – صف واحد (quick-simple-ar) – بدون منتج واحد موجود',
      '🧪 كان سيتم تحديث منتج واحد موجود (السعر والضريبة من ملف العميل)',
    ]);
  });
});

describe('importFile — branches', () => {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url.includes('requestImageUploadURL')) return json('https://s3.test/put');
    if (url.startsWith('https://s3.test')) return new Response('', { status: 200 });
    if (url.includes('/products/import/progress')) return json({ processedRows: 1, importResultUrl: 'https://result.test/r.csv' });
    if (url.includes('/products/import')) { bodies.push(JSON.parse(String(init?.body))); return json({ importStarted: true }); }
    if (url.startsWith('https://result.test')) return new Response('', { status: 200 });
    return json({});
  }) as typeof fetch;
  const noSleep = async () => {};

  it('same prices (default): location 1, allSelect + allSamePrice on', async () => {
    bodies.length = 0;
    await new Platform('tok', fetchImpl, noSleep).importFile(new Uint8Array([1]), 'simple', 1, 7);
    expect(bodies[0]).toMatchObject({ locationArray: [1], allSelect: true, allSamePrice: true });
  });

  it('prices per branch: every location, allSelect + allSamePrice off (as MIMS sends)', async () => {
    bodies.length = 0;
    await new Platform('tok', fetchImpl, noSleep).importFile(new Uint8Array([1]), 'simple', 1, 7, undefined, { count: 3, samePrices: false });
    expect(bodies[0]).toMatchObject({ locationArray: [1, 2, 3], allSelect: false, allSamePrice: false });
  });

  it('a composite file keeps one price column: same prices', async () => {
    bodies.length = 0;
    await new Platform('tok', fetchImpl, noSleep).importFile(new Uint8Array([1]), 'composite', 1, 7, undefined, { count: 3, samePrices: false });
    expect(bodies[0]).toMatchObject({ locationArray: [1], allSelect: true, allSamePrice: true });
  });
});
