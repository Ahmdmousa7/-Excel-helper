import { describe, it, expect } from 'vitest';
import {
  mapColumns, numberedField, headerScores, normalizeArabicHeader, profileColumn, toFieldIndex,
  profileKey, loadProfile, saveProfile, type ProfileStore, HIGH_CONFIDENCE,
} from '../../../utils/core/mapping';
import { QUICK_SIMPLE_AR_HEADERS, QUICK_SIMPLE_EN_HEADERS } from '../../../utils/core/templates';
import { SIMPLE_UPLOAD_HEADERS } from '../../../utils/rewaaUploadTemplates';
import { REWAA_VARIABLE_HEADERS } from '../../../utils/ocrRewaaExport';

const fieldsOf = (headers: readonly string[], rows: unknown[][] = [], opts = {}) =>
  Object.fromEntries(mapColumns(headers, rows, opts).map((m) => [m.header, m.field]));

describe('normalizeArabicHeader', () => {
  it('unifies letters, drops hints, stars and diacritics', () => {
    expect(normalizeArabicHeader('تكلفة المنتج للحبة\n(غير شامل الضريبة)')).toBe('تكلفه المنتج للحبه');
    expect(normalizeArabicHeader('اسم المنتج *')).toBe('اسم المنتج');
    expect(normalizeArabicHeader('الحد الإدنى للكمية')).toBe('الحد الادني للكميه');
    expect(normalizeArabicHeader('\uFEFFProduct_SKU')).toBe('product sku');
    expect(normalizeArabicHeader('Re-order point')).toBe('re order point');
  });
});

describe('numberedField', () => {
  it.each([
    ['Pack1 Label', 'pack1_label'],
    ['Pack2 SKU', 'pack2_sku'],
    ['Pack3 DEF Retail Price', 'pack3_price'],
    ['Pack1 Ryiadh Retail Price', 'pack1_price'],
    ['Pack1 DEF Buy Price', 'pack1_buy_price'],
    ['Pack2 Purchasable', 'pack2_purchasable'],
    ['عبوة1 اسم العبوة', 'pack1_label'],
    ['عبوة2 رمز', 'pack2_sku'],
    ['عبوة1 DM سعر البيع بالتجزئة', 'pack1_price'],
    ['عبوة3 قابل للبيع', 'pack3_sellable'],
    ['اسم الحزمة 1', 'pack1_label'],
    ['حجم الحزمة 2', 'pack2_size'],
    ['باركود الحزمة 3', 'pack3_barcode'],
    ['سعر بيع الحزمة 1', 'pack1_price'],
    ['Option 1', 'option1_name'],
    ['Option 2 Value', 'option2_value'],
    ['Option 1 Name', 'option1_name'],
    ['خيار 1', 'option1_name'],
    ['خيار 3 القيمة', 'option3_value'],
    ['Product7 Rate', 'ingredient7_rate'],
    ['Product12 SKU', 'ingredient12_sku'],
    ['مقدار الاستخدام من المادة 4', 'ingredient4_rate'],
    ['مقدار الاستخدام من المادة10', 'ingredient10_rate'],
  ])('%s → %s', (h, f) => expect(numberedField(h)).toBe(f));

  it('non-numbered headers and unknown sub-fields → null', () => {
    expect(numberedField('Product SKU')).toBeNull();
    expect(numberedField('خيار 1 نوع الصنف')).toBeNull();
    expect(numberedField('عبوة1 نوع الصنف')).toBeNull();
  });
});

describe('headerScores', () => {
  it('exact synonym scores 1; a longer header containing it scores less', () => {
    expect(headerScores('السعر').get('retail_price')).toBe(1);
    const s = headerScores('سعر البيع الجديد').get('retail_price')!;
    expect(s).toBeGreaterThan(0.6);
    expect(s).toBeLessThan(1);
  });
  it('"supplier name" is the supplier, not the product name', () => {
    const s = headerScores('Supplier Name');
    expect(s.get('supplier')).toBe(1);
    expect(s.get('name') ?? 0).toBeLessThan(1);
  });
});

describe('profileColumn', () => {
  it('recognises barcodes, URLs, tax codes, yes/no, row numbers', () => {
    expect(profileColumn(['6281234567890', '6289876543210']).barcodeLike).toBe(1);
    expect(profileColumn(['https://x.test/a.png']).url).toBe(1);
    expect(profileColumn(['S', 'VATEX-SA-OOS']).taxCode).toBe(1);
    expect(profileColumn(['نعم', 'لا', 'yes']).yesNo).toBe(1);
    expect(profileColumn([1, 2, 3, 4]).sequential).toBe(true);
    expect(profileColumn(['', null]).filled).toBe(0);
  });
});

describe('mapColumns — Rewaa templates map completely', () => {
  it('Quick Import AR', () => {
    const m = fieldsOf([...QUICK_SIMPLE_AR_HEADERS]);
    expect(Object.values(m)).toEqual([
      'name', 'sku', 'barcode', 'category', 'subcategory', 'sub_subcategory', 'tax', 'retail_price',
      'stock_mgmt', 'qty', 'cost', 'buy_price', 'reorder_point', 'supplier', 'image_urls',
    ]);
  });

  it('Quick Import EN', () => {
    expect(Object.values(fieldsOf([...QUICK_SIMPLE_EN_HEADERS]))).toEqual([
      'name', 'sku', 'barcode', 'category', 'subcategory', 'sub_subcategory', 'tax', 'retail_price',
      'stock_mgmt', 'qty', 'cost', 'buy_price', 'reorder_point', 'supplier', 'image_urls',
    ]);
  });

  it('Full simple: every column, packs by number', () => {
    const m = fieldsOf([...SIMPLE_UPLOAD_HEADERS], [], { fromTemplate: true });
    expect(Object.values(m).filter((f) => f === null)).toEqual([]);
    expect(m['Pack1 SKU']).toBe('pack1_sku');
    expect(m['Product SKU']).toBe('sku');
  });

  it('Full variable: options and variant columns', () => {
    const m = fieldsOf([...REWAA_VARIABLE_HEADERS]);
    expect(m['Option 1']).toBe('option1_name');
    expect(m['Option 1 Value']).toBe('option1_value');
    expect(m['Variant SKU']).toBe('sku');
    expect(m['Variant Name']).toBe('variant_name');
    expect(m['Variant BARCODE']).toBe('barcode');
  });
});

describe('mapColumns — client sheets', () => {
  it('merged header cells: the header over an empty column names the full column next to it', () => {
    const headers = ['الوحدة', '', 'اسم الصنف', '', 'كود الصنف', 'سعر البيع'];
    const rows = Array.from({ length: 10 }, (_, i) => ['حبة', `منتج ${i}`, '', `C-${100 + i}`, '', 5 + i]);
    const f = toFieldIndex(mapColumns(headers, rows));
    expect(f.name).toEqual([1]);
    expect(f.sku).toEqual([3]);
    const m = mapColumns(headers, rows);
    expect(m[1].header).toBe(''); // the sheet's own header is shown as it is
  });

  it('merged header cells: no move onto a row-number column, a headed or half-empty neighbour, or with a saved profile', () => {
    const rows = Array.from({ length: 10 }, (_, i) => [i + 1, '', `منتج ${i}`, i % 2 ? 'x' : '']);
    expect(toFieldIndex(mapColumns(['', 'الباركود', 'اسم المنتج', ''], rows)).barcode ?? []).not.toContain(0); // row numbers
    const headed = Array.from({ length: 10 }, (_, i) => [`منتج ${i}`, '']);
    expect(toFieldIndex(mapColumns(['اسم المنتج', 'الباركود'], headed)).barcode ?? []).not.toContain(0);
    const half = Array.from({ length: 10 }, (_, i) => [i % 3 ? '' : `C-${i}`, '']);
    expect(toFieldIndex(mapColumns(['', 'كود الصنف'], half)).sku ?? []).not.toContain(0);
    const merged = Array.from({ length: 10 }, (_, i) => [`منتج ${i}`, '']);
    expect(toFieldIndex(mapColumns(['', 'اسم الصنف'], merged, { saved: { 'اسم الصنف': 'name' } })).name).toEqual([1]);
    expect(mapColumns([], [])).toEqual([]);
    // Big file: a full priced column keeps its header even next to a notes column with a few hundred values.
    const big = Array.from({ length: 20000 }, (_, i) => [`منتج ${i}`, 5 + (i % 7), i < 300 ? 'ملاحظة' : '']);
    expect(toFieldIndex(mapColumns(['اسم المنتج', 'السعر', ''], big)).retail_price).toEqual([1]);
    // A saved mapping with header-less columns comes back the same (keyed by position).
    const mem = new Map<string, string>();
    const store = { get: (k: string) => mem.get(k) ?? null, set: (k: string, v: string) => { mem.set(k, v); } };
    const hs = ['', 'اسم الصنف', '', 'السعر'];
    const rs = Array.from({ length: 10 }, (_, i) => [`منتج ${i}`, '', `C-${i}`, 5]);
    const first = mapColumns(hs, rs);
    saveProfile(store, first);
    const again = mapColumns(hs, rs, { saved: loadProfile(store, hs) ?? undefined });
    expect(toFieldIndex(again)).toEqual(toFieldIndex(first));
  });

  const headers = ['م', 'اسم الصنف', 'Item Name', 'الكود', 'رقم', 'السعر', 'التكلفه', 'القسم', 'ملاحظات', 'Column14'];
  const rows = [
    [1, 'شاي كرك', 'Karak Tea', 'T-1', '6281234567890', 5, 2, 'مشروبات', 'حار', ''],
    [2, 'لاتيه', 'Latte', 'L-1', '6289876543210', 16, 6, 'مشروبات', '', ''],
    [3, 'برجر', 'Burger', 'B-1', '6280000000017', 29, 12, 'برجر', 'بدون بصل', ''],
  ];
  const result = mapColumns(headers, rows);
  const by = Object.fromEntries(result.map((m) => [m.header, m]));

  it('maps by header and by content', () => {
    expect(by['اسم الصنف'].field).toBe('name');
    expect(by['Item Name'].field).toBe('name_en'); // the Arabic column is the product name
    expect(by['الكود'].field).toBe('sku');
    expect(by['السعر'].field).toBe('retail_price');
    expect(by['التكلفه'].field).toBe('cost');
    expect(by['القسم'].field).toBe('category');
  });

  it('a column named "رقم" holding 13-digit codes is the barcode, from content', () => {
    expect(by['رقم'].field).toBe('barcode');
    expect(by['رقم'].reasons).toContain('barcode-digits');
  });

  it('row numbers, free text and empty columns stay unmapped, with a reason', () => {
    expect(by['م']).toMatchObject({ field: null, reasons: ['row-number'] });
    expect(by['ملاحظات'].field).toBeNull();
    expect(by['Column14']).toMatchObject({ field: null, reasons: ['empty'] });
  });

  it('a price header over text values is not trusted', () => {
    const m = mapColumns(['السعر'], [['غالي'], ['رخيص'], ['متوسط']]);
    expect(m[0].field).toBeNull();
  });

  it('confidence is high for exact headers', () => {
    expect(by['السعر'].confidence).toBeGreaterThanOrEqual(HIGH_CONFIDENCE);
  });

  it('one field per column, one column per field', () => {
    const fields = result.map((m) => m.field).filter(Boolean);
    expect(new Set(fields).size).toBe(fields.length);
  });

  it('an English-only name column is the product name when it is the only one', () => {
    const m = mapColumns(['Item Name', 'Price'], [['Tea', 5], ['Coffee', 7]]);
    expect(m[0].field).toBe('name');
  });

  it('a size column holds option values, and names the option', () => {
    const headers = ['الاسم', 'الحجم', 'السعر'];
    const rows = [['برجر', 'صغير', 22], ['برجر', 'كبير', 29]];
    const m = mapColumns(headers, rows);
    expect(m[1].field).toBe('option1_value');
  });

  it('a Pack SKU column never becomes the product SKU', () => {
    const m = fieldsOf(['Name', 'Pack1 SKU', 'SKU']);
    expect(m['Pack1 SKU']).toBe('pack1_sku');
    expect(m.SKU).toBe('sku');
  });

  it('toFieldIndex gives { field: [col] }', () => {
    expect(toFieldIndex(result).name).toEqual([1]);
  });
});

describe('saved profiles', () => {
  const memory = (): ProfileStore & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, get: (k) => data.get(k) ?? null, set: (k, v) => void data.set(k, v) };
  };

  it('the key ignores column order and spelling variants', () => {
    expect(profileKey(['السعر', 'اسم الصنف'])).toBe(profileKey(['اسم الصنف ', 'السعر']));
  });

  it('a saved mapping is used next time, including deliberate blanks', () => {
    const store = memory();
    const headers = ['الاسم', 'خانة غريبة'];
    const first = mapColumns(headers, []);
    first[1] = { ...first[1], field: 'description' };
    saveProfile(store, first);
    const saved = loadProfile(store, headers)!;
    const again = mapColumns(headers, [], { saved });
    expect(again.map((m) => [m.field, m.reasons[0]])).toEqual([['name', 'saved'], ['description', 'saved']]);
  });

  it('missing or broken profile → undefined', () => {
    const store = memory();
    expect(loadProfile(store, ['a'])).toBeUndefined();
    store.data.set('rewaa-helper:mapping:a', '{oops');
    expect(loadProfile(store, ['a'])).toBeUndefined();
  });
});
