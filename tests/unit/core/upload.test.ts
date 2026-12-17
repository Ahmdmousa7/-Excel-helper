import { describe, expect, it } from 'vitest';
import { buildOutputs, fieldColumn } from '../../../utils/core/output';
import { bySheetRow, cellMarks, finalRows, runChecks, NO_DECISIONS } from '../../../utils/core/review';
import { classifyProducts } from '../../../utils/core/classify';
import {
  arStamp, namelessSheet, existingReport, matchExisting, renumberGenerated, noteTitle, planUpload, shouldFlag, suggestFix, withoutRows, zohoNote,
  NO_CHOICES, type UploadResult,
} from '../../../utils/core/upload';

// Synthetic data only.
const headers = ['الاسم', 'SKU', 'باركود', 'السعر', 'التصنيف'];
const fields = { name: [0], sku: [1], barcode: [2], retail_price: [3], category: [4] };
const sheet: unknown[][] = [
  ['شاي كرك', 'T-1', '6281000000017', 5, 'مشروبات'],
  ['قهوة', 'C-1', '', 9, 'مشروبات'],
  ['برجر لحم - صغير', 'B-1', '', 22, 'وجبات'],
  ['برجر لحم - كبير', 'B-2', '', 29, 'وجبات'],
];

async function files() {
  const groups = classifyProducts(sheet, fields).groups;
  const variableRows = new Set(groups.filter((g) => g.kind === 'variable').flatMap((g) => g.rows));
  const run = await runChecks({ rows: sheet, headers, fields, variableRows });
  const rows = bySheetRow(finalRows(run, headers.length, NO_DECISIONS), sheet.length);
  return buildOutputs({ headers, fields, rows, groups }).files;
}

describe('fieldColumn', () => {
  it('finds Quick columns by position and Full columns by header', async () => {
    const f = await files();
    const simple = f.find((x) => x.kind === 'simple')!;
    const variable = f.find((x) => x.kind === 'variable')!;
    expect(fieldColumn(simple, 'sku')).toBe(1);
    expect(fieldColumn(simple, 'retail_price')).toBe(7);
    expect(variable.headers[fieldColumn(variable, 'sku')!]).toBe('Variant SKU');
    expect(fieldColumn(simple, 'nope')).toBeUndefined();
  });
});

describe('matchExisting', () => {
  it('matches by SKU (case / spacing ignored) and lists the differences', async () => {
    const f = await files();
    const m = matchExisting(f, [
      { sku: 't-1 ', name: 'شاي كرك', price: 4, barcode: '6281000000017' },
      { sku: 'B-2', name: 'برجر كبير', price: 29 },
      { sku: 'X-9', name: 'غير موجود في الملف' },
    ]);
    expect(m.map((x) => x.sku).sort()).toEqual(['B-2', 'T-1']);
    const tea = m.find((x) => x.sku === 'T-1')!;
    expect(tea.kind).toBe('simple');
    expect(tea.diffs).toEqual(['price']);
    expect(m.find((x) => x.sku === 'B-2')!.kind).toBe('variable');
  });

  it('a variant: its product name counts as the same name', async () => {
    const m = matchExisting(await files(), [{ sku: 'B-2', name: 'برجر لحم | كبير', altNames: ['برجر لحم', 'كبير'], price: 29 }]);
    expect(m[0].diffs).toEqual([]);
  });

  it('nothing in the account → no matches', async () => {
    expect(matchExisting(await files(), [])).toEqual([]);
  });

  it('report: header + one row per product, with the action', async () => {
    const m = matchExisting(await files(), [{ sku: 'T-1', name: 'شاي', price: 5 }]);
    const ar = existingReport(m, 'update', 'ar');
    expect(ar[0][0]).toBe('SKU');
    expect(ar).toHaveLength(2);
    expect(ar[1]).toContain('تم تحديثه');
    expect(ar[1]).toContain('الاسم');
    expect(existingReport(m, null, 'en')[1]).toContain('Waiting for a decision');
  });
});

describe('planUpload', () => {
  const base = { accountProducts: 0, taxChange: false, taxReady: true, checksBlocked: false };

  it('a new account: no choices to make, files in order', async () => {
    const f = await files();
    const p = planUpload({ ...base, files: f, matches: [], choices: NO_CHOICES });
    expect(p.missing).toEqual([]);
    expect(p.canStart).toBe(true);
    expect(p.steps.map((s) => s.kind)).toEqual(['simple', 'variable']);
  });

  it('existing products and an account with products: both choices are asked, no default', async () => {
    const f = await files();
    const matches = matchExisting(f, [{ sku: 'T-1', name: 'شاي كرك' }]);
    const p = planUpload({ ...base, accountProducts: 50, files: f, matches, choices: NO_CHOICES });
    expect(p.missing.sort()).toEqual(['deleteAll', 'existing']);
    expect(p.canStart).toBe(false);
    expect(p.blockers).toContain('choices');
  });

  it('keep + update: existing rows leave the create file and become an update step', async () => {
    const f = await files();
    const matches = matchExisting(f, [{ sku: 'T-1', name: 'شاي كرك' }]);
    const p = planUpload({ ...base, accountProducts: 50, files: f, matches, choices: { existing: 'update', deleteAll: false } });
    expect(p.canStart).toBe(true);
    const simple = p.steps.find((s) => s.kind === 'simple')!;
    expect(simple.count).toBe(1);
    expect(simple.leftOut).toBe(1);
    expect(simple.file!.rows.map((r) => r[1])).toEqual(['C-1']);
    expect(p.steps[p.steps.length - 1]).toMatchObject({ kind: 'update', count: 1 });
    expect(p.updates).toHaveLength(1);
  });

  it('skip: left out, no update step', async () => {
    const f = await files();
    const matches = matchExisting(f, [{ sku: 'T-1', name: 'شاي كرك' }]);
    const p = planUpload({ ...base, accountProducts: 50, files: f, matches, choices: { existing: 'skip', deleteAll: false } });
    expect(p.steps.some((s) => s.kind === 'update')).toBe(false);
    expect(p.updates).toEqual([]);
  });

  it('delete-all: the existing choice is not needed, everything is uploaded after the delete', async () => {
    const f = await files();
    const matches = matchExisting(f, [{ sku: 'T-1', name: 'شاي كرك' }]);
    const p = planUpload({ ...base, accountProducts: 50, taxChange: true, files: f, matches, choices: { existing: null, deleteAll: true } });
    expect(p.missing).toEqual([]);
    expect(p.steps.map((s) => s.kind)).toEqual(['tax', 'delete', 'simple', 'variable']);
    expect(p.deletes).toBe(50);
    expect(p.steps.find((s) => s.kind === 'simple')!.count).toBe(2);
  });

  it('tax not decided or a blocking check stops the upload', async () => {
    const f = await files();
    const p = planUpload({ ...base, taxReady: false, checksBlocked: true, files: f, matches: [], choices: NO_CHOICES });
    expect(p.blockers).toEqual(['tax', 'checks']);
    expect(p.canStart).toBe(false);
  });

  it('no files → blocked', () => {
    expect(planUpload({ ...base, files: [], matches: [], choices: NO_CHOICES }).blockers).toEqual(['no-files']);
  });
});

describe('withoutRows', () => {
  it('keeps rows, marks and sources aligned; counts whole variable products', async () => {
    const f = await files();
    const v = f.find((x) => x.kind === 'variable')!;
    const one = withoutRows(v, new Set([0]));
    expect(one.rows).toHaveLength(v.rows.length - 1);
    expect(one.source).toEqual(v.source.slice(1));
    expect(one.products).toBe(v.products);
    const all = withoutRows(v, new Set(v.rows.map((_, i) => i)));
    expect(all.products).toBe(0);
  });
});

describe('suggestFix', () => {
  it('maps common platform messages', () => {
    expect(suggestFix('Category not found')).toContain('التصنيف');
    expect(suggestFix('Barcode already exists', 'en')).toContain('barcode');
    expect(suggestFix('Product RAW-SAUCE not found')).toContain('المكوّن');
    expect(suggestFix('something odd')).toBeUndefined();
  });
});

describe('zohoNote', () => {
  const when = new Date('2026-12-16T11:20:00Z'); // 2:20 PM Riyadh
  const result: UploadResult = {
    outcome: 'ok', when,
    tax: { vat: '300000000000003', settings: 'already' },
    products: { mode: 'keep', before: 1204, fileRows: 328, created: 321, simple: 276, variableProducts: 12, variableRows: 41, composite: 4, updated: 37, total: 1525, verify: true },
    rejected: 7, existing: { count: 37, action: 'update' }, problems: [], attachments: ['summary.jpg', 'rejected.xlsx'],
  };

  it('stamp: Riyadh time, Arabic am/pm', () => {
    expect(arStamp(when)).toBe('16/12/2026 – 2:20 م');
  });

  it('the userscript format, with rejected and existing in المطلوب', () => {
    const t = zohoNote(result);
    const lines = t.split('\n');
    expect(lines[0]).toBe('⚠️ إعداد الحساب (الضريبة + المنتجات) – يحتاج مراجعة');
    expect(lines[1]).toBe('16/12/2026 – 2:20 م');
    expect(t).toContain('👉 المطلوب:\n• 7 صفوف رفضتها المنصة');
    expect(t).toContain('• 37 منتج موجود في الحساب من قبل – مرفق تقرير للعميل (تم تحديثها)');
    expect(t).toContain('الرقم الضريبي 300000000000003 – الإعدادات مضبوطة من قبل ✅');
    expect(t).toContain('تمت الإضافة بدون حذف المنتجات الحالية، وكان عددها 1,204.');
    expect(t).toContain('المنتجات اللي انرفعت: 321 من 328');
    expect(t).toContain('• منتجات متعددة (أحجام/خيارات): 12 منتج – 41 خيار');
    expect(t).toContain('إجمالي المنتجات على المنصة: 1,525');
    expect(t).toContain('التحقق: العدد في المنصة مطابق للمرفوع ✅');
    expect(t).toContain('المرفقات:\n• summary.jpg');
    expect(t).not.toMatch(/\n{3,}/);
  });

  it('a clean run: ✅ header, no المطلوب, no flag', () => {
    const clean = { ...result, rejected: 0, existing: { count: 0, action: null }, products: { ...result.products!, fileRows: 321 } };
    const t = zohoNote(clean);
    expect(t.split('\n')[0]).toBe('✅ تم إعداد الحساب (الضريبة + المنتجات)');
    expect(t).not.toContain('المطلوب');
    expect(t).toContain('المنتجات اللي انرفعت: 321\n');
    expect(shouldFlag(clean)).toBe(false);
    expect(shouldFlag(result)).toBe(true);
  });

  it('explicit "out of scope" products: the line says what they got', () => {
    const keep = zohoNote({ ...result, tax: { ...result.tax!, explicitOos: { count: 3, as: 'oos' } } });
    expect(keep).toContain('• 3 منتجات كتب عليها العميل "خارج النطاق" – انرفعت خارج النطاق (حسب قرارك)');
    const s = zohoNote({ ...result, tax: { ...result.tax!, explicitOos: { count: 1, as: 's' } } });
    expect(s).toContain('• منتج واحد كتب عليها العميل "خارج النطاق" – انرفعت خاضعة S (التاجر مسجّل)');
    expect(zohoNote(result)).not.toContain('خارج النطاق');
  });

  it('unnamed products go in المطلوب (real and dry)', () => {
    const clean = { ...result, rejected: 0, existing: { count: 0, action: null }, nameless: 3 };
    for (const t of [zohoNote(clean), zohoNote({ ...clean, dry: true, dryLines: [] })]) {
      expect(t).toContain('👉 المطلوب:');
      expect(t).toContain('• 3 منتجات بدون اسم – تحتاج الاسم من العميل');
    }
    expect(zohoNote({ ...clean, nameless: 0 })).not.toContain('بدون اسم');
  });

  it('unnamed products flag the task and point to the attached list', () => {
    const clean = { ...result, rejected: 0, existing: { count: 0, action: null }, problems: [], outcome: 'ok' as const, nameless: 2 };
    expect(shouldFlag(clean)).toBe(true);
    expect(shouldFlag({ ...clean, nameless: 0 })).toBe(false);
    const t = zohoNote({ ...clean, attachments: ['nameless-products-T1.xlsx'] });
    expect(t.split('\n')[0]).toContain('يحتاج مراجعة');
    expect(t).toContain('• منتجين بدون اسم – تحتاج الاسم من العميل (القائمة في الملف المرفق)');
  });

  it('the skipped template rows line is there even without products', () => {
    const t = zohoNote({ ...result, products: undefined, rejected: 0, existing: { count: 0, action: null }, skippedRows: 3 });
    expect(t).toContain('تم تجاهل 3 صفوف فاضية من القالب');
  });

  it('delete mode does not mention existing products', () => {
    const t = zohoNote({ ...result, products: { ...result.products!, mode: 'delete' } });
    expect(t).toContain('تم حذف المنتجات الحالية قبل الرفع، وكان عددها 1,204.');
    expect(t).not.toContain('موجود في الحساب من قبل');
  });
});

describe('zohoNote — FLAG', () => {
  const base: UploadResult = {
    outcome: 'ok', when: new Date('2026-12-16T11:20:00Z'),
    products: { mode: 'new', before: 0, fileRows: 2, created: 2, simple: 2, variableProducts: 0, variableRows: 0, composite: 0, updated: 0, total: 2, verify: true },
    rejected: 0, existing: { count: 0, action: null }, problems: [], attachments: [],
  };
  it('FLAG forces "needs review" and mentions the owner', () => {
    const t = zohoNote(base, { flag: true, mention: 'crm[user#1#2]crm' });
    expect(t.split('\n')[0]).toBe('⚠️ رفع المنتجات – يحتاج مراجعة');
    expect(t).toContain('👉 crm[user#1#2]crm يرجى المراجعة');
  });
  it('FLAG off → ✅ even with nothing to do', () => {
    expect(zohoNote(base, { flag: false }).split('\n')[0]).toBe('✅ تم رفع المنتجات');
  });
});

describe('noteTitle', () => {
  it('counts an update-only run as a products run', () => {
    expect(noteTitle({ tax: undefined, products: undefined, existing: { count: 20, action: 'update' } })).toBe('رفع المنتجات');
    expect(noteTitle({ tax: undefined, products: undefined, existing: { count: 20, action: 'skip' } })).toBe('إعداد الضريبة');
  });
});

describe('renumberGenerated', () => {
  it('gives a generated SKU that the account already uses a free code, everywhere it appears', async () => {
    const s: unknown[][] = [['شاي', '', '', 5, 'مشروبات'], ['قهوة', 'Rewaa-2', '', 9, 'مشروبات']];
    const groups = classifyProducts(s, fields).groups;
    const run = await runChecks({ rows: s, headers, fields });
    const rows = bySheetRow(finalRows(run, headers.length, NO_DECISIONS), s.length);
    const built = buildOutputs({ headers, fields, rows, groups, marks: cellMarks(run, NO_DECISIONS) }).files;
    const sku = (fs: typeof built) => fs.flatMap((x) => x.rows.map((r) => r[fieldColumn(x, 'sku')!]));
    expect(sku(built)).toContain('Rewaa-1');
    const out = renumberGenerated(built, [{ sku: 'rewaa-1', name: 'منتج قديم' }, { sku: 'Rewaa-3', name: 'آخر' }]);
    expect(out.renamed).toBe(1);
    expect(sku(out.files)).toEqual(expect.arrayContaining(['Rewaa-4', 'Rewaa-2']));
    expect(sku(out.files)).not.toContain('Rewaa-1');
    expect(renumberGenerated(built, [{ sku: 'X', name: 'x' }]).renamed).toBe(0);
  });
});

describe('renumberGenerated — packs and barcodes', () => {
  const h = ['Name', 'SKU', 'Barcode', 'Price', 'Pack1 Label', 'Pack1 Size', 'Pack1 SKU'];
  const f = { name: [0], sku: [1], barcode: [2], retail_price: [3], pack1_label: [4], pack1_size: [5], pack1_sku: [6] };
  async function built(s: unknown[][]) {
    const groups = classifyProducts(s, f).groups;
    const run = await runChecks({ rows: s, headers: h, fields: f });
    const rows = bySheetRow(finalRows(run, h.length, NO_DECISIONS), s.length);
    return buildOutputs({ headers: h, fields: f, rows, groups, marks: cellMarks(run, NO_DECISIONS), simpleTemplate: 'full', lang: 'en' }).files;
  }
  type Files = Awaited<ReturnType<typeof built>>;
  const main = (fs: Files) => fs.flatMap((x) => x.rows.map((r) => r[fieldColumn(x, 'sku')!]));
  const pack = (fs: Files) => fs.flatMap((x) => { const c = x.headers.findIndex((hh) => /^pack\s*1\s*sku/i.test(hh.trim())); return x.rows.map((r) => r[c]); });

  it("a generated pack SKU follows its product's new code", async () => {
    const fs0 = await built([['Tea', '', '', 5, 'Box', 6, '']]);
    expect(pack(fs0)).toEqual(['Rewaa-1-P1']);
    const out = renumberGenerated(fs0, [{ sku: 'Rewaa-1', name: 'Old' }]);
    expect(main(out.files)).toEqual(['Rewaa-2']);
    expect(pack(out.files)).toEqual(['Rewaa-2-P1']);
  });

  it('the pack follows its product even when the account has the old pack code too', async () => {
    const fs0 = await built([['Tea', '', '', 5, 'Box', 6, '']]);
    const out = renumberGenerated(fs0, [{ sku: 'Rewaa-1', name: 'Old' }, { sku: 'Rewaa-1-P1', name: 'Old - Box' }]);
    expect(main(out.files)).toEqual(['Rewaa-2']);
    expect(pack(out.files)).toEqual(['Rewaa-2-P1']);
  });

  it('the same file uploaded again keeps its product and its pack', async () => {
    const fs0 = await built([['Tea', '', '', 5, 'Box', 6, '']]);
    const out = renumberGenerated(fs0, [{ sku: 'Rewaa-1', name: 'Tea' }, { sku: 'Rewaa-1-P1', name: 'Tea - Box' }]);
    expect(main(out.files)).toEqual(['Rewaa-1']);
    expect(pack(out.files)).toEqual(['Rewaa-1-P1']);
  });

  it('a moved pack code that is already used gets the next free one', async () => {
    const fs0 = await built([['Tea', '', '', 5, 'Box', 6, '']]);
    const out = renumberGenerated(fs0, [{ sku: 'Rewaa-1', name: 'Old' }, { sku: 'Rewaa-2-P1', name: 'Other' }]);
    expect(main(out.files)).toEqual(['Rewaa-2']);
    expect(pack(out.files)).toEqual(['Rewaa-2-P1-1']);
  });

  it('a new code is never a barcode already used, in the account or the file', async () => {
    const fs0 = await built([['Tea', '', 'Rewaa-2', 5, '', '', '']]);
    const out = renumberGenerated(fs0, [{ sku: 'Rewaa-1', name: 'Old', barcode: 'Rewaa-3' }]);
    expect(main(out.files)).toEqual(['Rewaa-4']);
  });
});

describe('renumberGenerated — composite ingredient references', () => {
  it('leaves an ingredient found by name alone when its real SKU is in the account', async () => {
    const h = ['Name', 'SKU', 'Price', 'Ingredient', 'Rate'];
    const f = { name: [0], sku: [1], retail_price: [2], ingredient1_name: [3], ingredient1_rate: [4] };
    const s: unknown[][] = [['Cheese', 'CH-1', 2, '', ''], ['Toast', 'TS-1', 9, 'Cheese', 1]];
    const groups = classifyProducts(s, f).groups;
    const run = await runChecks({ rows: s, headers: h, fields: f });
    const rows = bySheetRow(finalRows(run, h.length, NO_DECISIONS), s.length);
    const built = buildOutputs({ headers: h, fields: f, rows, groups, marks: cellMarks(run, NO_DECISIONS) }).files;
    const out = renumberGenerated(built, [{ sku: 'ch-1', name: 'Cheese' }]);
    expect(out.renamed).toBe(0);
    expect(JSON.stringify(out.files.map((x) => x.rows))).not.toContain('CH-2');
  });
});

describe('renumberGenerated — suffixed duplicates', () => {
  it('renames a tool-suffixed X-1 that the account already has', async () => {
    const s: unknown[][] = [['شاي', 'X', '', 5, 'م'], ['قهوة', 'X', '', 9, 'م']];
    const groups = classifyProducts(s, fields).groups;
    const run = await runChecks({ rows: s, headers, fields });
    const rows = bySheetRow(finalRows(run, headers.length, NO_DECISIONS), s.length);
    const built = buildOutputs({ headers, fields, rows, groups, marks: cellMarks(run, NO_DECISIONS) }).files;
    const out = renumberGenerated(built, [{ sku: 'X-1', name: 'قديم' }]);
    const sku = out.files.flatMap((x) => x.rows.map((r) => r[fieldColumn(x, 'sku')!]));
    expect(sku).toEqual(expect.arrayContaining(['X', 'X-2']));
    expect(sku).not.toContain('X-1');
  });
});

describe('renumberGenerated — the same file uploaded again', () => {
  it('keeps a generated code that the account has under the same product name', async () => {
    const s: unknown[][] = [['شاي', '', '', 5, 'مشروبات']];
    const groups = classifyProducts(s, fields).groups;
    const run = await runChecks({ rows: s, headers, fields });
    const rows = bySheetRow(finalRows(run, headers.length, NO_DECISIONS), s.length);
    const built = buildOutputs({ headers, fields, rows, groups, marks: cellMarks(run, NO_DECISIONS) }).files;
    expect(renumberGenerated(built, [{ sku: 'Rewaa-1', name: 'شاي' }]).renamed).toBe(0);
    expect(renumberGenerated(built, [{ sku: 'Rewaa-1', name: 'قهوة' }]).renamed).toBe(1);
  });
});

describe('matchExisting — price noise', () => {
  it('a price stored as 5.00000001 is not a change; 5.01 is', async () => {
    const f = await files();
    const at = (price: number) => matchExisting(f, [{ sku: 'T-1', name: 'شاي كرك', price }])[0].diffs;
    expect(at(5.00000001)).not.toContain('price');
    expect(at(5.01)).toContain('price');
  });
});

describe('namelessSheet', () => {
  it('lists each nameless product with its row in the client Excel, and a column for the right name', () => {
    const rows = namelessSheet([{ sku: 'N-1', productName: 'منتج بدون اسم – N-1', barcode: '', retailPrice: 5 }], { 'منتج بدون اسم – N-1': 7 });
    expect(rows[0]).toEqual(['صف Excel', 'SKU', 'الاسم الحالي', 'الباركود', 'سعر البيع', 'الاسم الصحيح (من العميل)']);
    expect(rows[1]).toEqual([7, 'N-1', 'منتج بدون اسم – N-1', '', 5, '']);
  });
});
