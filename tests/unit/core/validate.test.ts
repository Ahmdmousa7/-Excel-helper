import { describe, it, expect } from 'vitest';
import {
  validateRows, normalizeBoolean, normalizeTax, hasInvalidIdChars, lossAlert, RULES, FIELDS, repairIdentifier, isValidGtin, repairIdentifierDetail, isBarcodeText, isNamelessName,
  type ValidationOptions,
} from '../../../utils/core/validate';

const OPTS: ValidationOptions = { costIncVat: false, retailIncVat: true };

/** Build headers + mapping from `{ header: fieldKey }`. */
function setup(cols: Record<string, string>) {
  const headers = Object.keys(cols);
  const mapping: Record<string, number[]> = {};
  headers.forEach((h, i) => (mapping[cols[h]] ??= []).push(i));
  return { headers, mapping };
}

async function run(cols: Record<string, string>, rows: unknown[][], opts: Partial<ValidationOptions> = {}) {
  const { headers, mapping } = setup(cols);
  const res = await validateRows(rows, headers, mapping, { ...OPTS, ...opts });
  const col = (name: string) => res.rows.map((r) => r[headers.indexOf(name)]);
  const rules = res.findings.map((f) => f.rule);
  return { ...res, col, rules };
}

describe('rule catalogue', () => {
  it('every rule has a severity and both languages', () => {
    for (const [id, r] of Object.entries(RULES)) {
      expect(['auto', 'confirm', 'block'], id).toContain(r.severity);
      expect(r.en && r.ar, id).toBeTruthy();
    }
  });
  it('fields have unique keys', () => {
    expect(new Set(FIELDS.map((f) => f.key)).size).toBe(FIELDS.length);
  });
});

describe('single-value helpers', () => {
  it('normalizeBoolean', () => {
    expect(normalizeBoolean('Yes')).toBe('yes');
    expect(normalizeBoolean('نعم')).toBe('yes');
    expect(normalizeBoolean(0)).toBe('no');
    expect(normalizeBoolean('')).toBe('Empty');
    expect(normalizeBoolean('maybe')).toBe('Invalid');
  });
  it('normalizeTax', () => {
    expect(normalizeTax('s')).toBe('S');
    expect(normalizeTax('vatex-sa-oos')).toBe('VATEX-SA-OOS');
    expect(normalizeTax('')).toBe('');
    expect(normalizeTax('15%')).toBeNull();
  });
  it('hasInvalidIdChars', () => {
    expect(hasInvalidIdChars('SKU-1_a|ب 2')).toBe(false);
    expect(hasInvalidIdChars('SKU#1')).toBe(true);
  });
  it('lossAlert compares VAT-inclusive and reads locale numbers', () => {
    const loss = lossAlert('100', '110', OPTS);
    expect(loss?.cost).toBeCloseTo(115);
    expect(loss?.retail).toBe(110);
    expect(lossAlert('1,000', '1,200', OPTS)).toBeNull();
    expect(lossAlert('x', '5', OPTS)).toBeNull();
  });
});

describe('names', () => {
  it('empty name is an error', async () => {
    const r = await run({ Name: 'name' }, [['']]);
    expect(r.errors.map((e) => e.msg)).toEqual(['[Name]: Empty Name']);
    expect(r.rules).toEqual(['name-empty']);
  });

  it('line breaks are removed in every file', async () => {
    const r = await run({ Name: 'name' }, [['شاي كرك\nكوب']]);
    expect(r.col('Name')).toEqual(['شاي كرك كوب']);
    expect(r.actions[0]).toEqual(['Removed Line Break (Product Name)']);
  });

  it('hyphens stay in a simple file and are replaced in a variable file', async () => {
    const simple = await run({ Name: 'name' }, [['Coca-Cola']]);
    expect(simple.col('Name')).toEqual(['Coca-Cola']);
    const variable = await run({ Name: 'name' }, [['برجر - كبير']], { productKind: 'variable' });
    expect(variable.col('Name')).toEqual(['برجر | كبير']);
    expect(variable.rules).toEqual(['name-hyphen-variable']);
  });
});

describe('identifiers', () => {
  it('a numeric barcode is written in plain ASCII digits', async () => {
    const r = await run({ Name: 'name', SKU: 'sku', Barcode: 'barcode' }, [['A', 'S1', 6287013210006], ['B', 'S2', 1e21]]);
    expect(r.col('Barcode')).toEqual(['6287013210006', '1000000000000000000000']);
    expect(r.actions[1]).toContain('Fixed Scientific Notation/Trim Space (Barcode)');
  });

  it('Arabic-Indic digits in a SKU become ASCII', async () => {
    const r = await run({ Name: 'name', SKU: 'sku' }, [['A', '٠٠١٢٣']]);
    expect(r.col('SKU')).toEqual(['00123']);
    expect(r.actions[0]).toEqual(['Converted Arabic Digits (SKU)']);
  });

  it('text already in scientific notation is reported, not expanded', async () => {
    const r = await run({ Name: 'name', Barcode: 'barcode' }, [['A', '6.28701E+12']]);
    expect(r.col('Barcode')).toEqual(['6.28701E+12']);
    expect(r.errors[0].msg).toBe('[Barcode]: Scientific notation (digits lost)');
  });

  it('invalid characters are an error', async () => {
    const r = await run({ Name: 'name', SKU: 'sku' }, [['A', 'S#1']]);
    expect(r.rules).toEqual(['id-invalid-chars']);
  });

  it('scanner mistakes are recovered and must be confirmed; an unreadable barcode is removed', async () => {
    const r = await run({ Name: 'name', SKU: 'sku', Barcode: 'barcode' }, [
      ['A', ']C16287019650934', ''], ['B', '\'_ç(é"ç&"ç&"(', ''], ['C', '21`6281011411021', 'اففحس:ظظلاشهي'], ['D', 'S#1', ''],
    ], { repairs: true });
    expect(r.col('SKU')).toEqual(['6287019650934', '4895239139135', '6281011411021', 'S#1']);
    expect(r.col('Barcode')).toEqual(['', '', '', '']);
    // `21\`` held digits: it may have been part of the code, so it is asked apart.
    expect(r.rules).toEqual(['id-repaired', 'id-repaired', 'id-repaired-trimmed', 'barcode-cleared', 'id-invalid-chars']);
    expect(RULES['id-repaired'].severity).toBe('confirm');
    expect(RULES['id-repaired-trimmed'].severity).toBe('confirm');
  });

  it('repairIdentifierDetail says what was cut off when it held letters or digits', () => {
    expect(repairIdentifierDetail('[6281036002389]')).toEqual({ value: '6281036002389', trimmed: null });
    expect(repairIdentifierDetail("'6281036002389")).toEqual({ value: '6281036002389', trimmed: null });
    expect(repairIdentifierDetail(']C16287019650934')).toEqual({ value: '6287019650934', trimmed: null });
    expect(repairIdentifierDetail('6281036002389|.')).toEqual({ value: '6281036002389', trimmed: null });
    expect(repairIdentifierDetail('6281011411021/2')).toEqual({ value: '6281011411021', trimmed: '/2' });
    expect(repairIdentifierDetail('6281011411021.1')).toEqual({ value: '6281011411021', trimmed: '.1' });
    expect(repairIdentifierDetail('0.06281071111169')).toEqual({ value: '6281071111169', trimmed: '0.' });
    expect(repairIdentifierDetail('S#1')).toBeNull();
  });

  it('words in the barcode column block instead of being cleared; an Arabic-keyboard scan is still cleared', async () => {
    const cols = { Name: 'name', SKU: 'sku', Barcode: 'barcode' };
    const r = await run(cols, [
      ['عصير برتقال', 'A1', 'عصير (كبير)'], ['منتج حلو', 'A2', 'منتج/1'], ['C', 'A3', 'كرتون 12 حبة'], ['D', 'A4', 'اففحس:ظظلاشهي'],
      ...[5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map((i) => [`P${i}`, `A${i}`, '6281036002389']),
    ], { repairs: true });
    expect(r.rules.filter((x) => x !== 'barcode-duplicate')).toEqual(['barcode-text', 'barcode-text', 'barcode-cleared']); // `كرتون 12 حبة` has only allowed characters: untouched
    expect(r.col('Barcode').slice(0, 4)).toEqual(['عصير (كبير)', 'منتج/1', 'كرتون 12 حبة', '']);
    expect(RULES['barcode-text'].severity).toBe('block');
    // A column where words are common is a mapping mistake: every Arabic cell blocks.
    const col = await run(cols, [['A', 'A1', 'شاي/1'], ['B', 'B1', 'قهوة:2'], ['C', 'C1', 'سكر.3'], ['D', 'D1', '6281036002389']], { repairs: true });
    expect(col.rules).toEqual(['barcode-text', 'barcode-text', 'barcode-text']);
    expect(isBarcodeText('اففحس:ظظ')).toBe(false);
    // Plain words (only allowed characters) in such a column block too.
    const plain = await run(cols, [['شاي اخضر', 'A1', 'شاي اخضر'], ['قهوة عربية', 'B1', 'قهوة عربية'], ['حليب طازج', 'C1', 'حليب طازج'], ['ماء', 'D1', 'ماء']], { repairs: true });
    expect(plain.rules).toEqual(['barcode-text', 'barcode-text', 'barcode-text', 'barcode-text']);
  });

  it('a very long text in a barcode cell is checked fast (no runaway regex)', async () => {
    const long = '(' + 'ب'.repeat(30000);
    const t0 = performance.now();
    expect(isBarcodeText(long)).toBe(true);
    expect(isBarcodeText('(' + 'بب x'.repeat(60))).toBe(true);
    const r = await run({ Name: 'name', SKU: 'sku', Barcode: 'barcode' }, [['A', 'A1', long + ':']], { repairs: true });
    expect(r.rules).toEqual(['barcode-text']);
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('brackets, a colon or a plus are accepted in a SKU or barcode; a clear code around them is still recovered', async () => {
    const r = await run({ Name: 'name', SKU: 'sku', Barcode: 'barcode' }, [['A', 'A(2)', 'X:5'], ['B', 'B[1]{2}', 'A+B'], ['C', 'C1', '[6281036002389]']], { repairs: true });
    expect(r.col('SKU')).toEqual(['A(2)', 'B[1]{2}', 'C1']);
    expect(r.col('Barcode')).toEqual(['X:5', 'A+B', '6281036002389']);
    expect(r.rules).toEqual(['id-repaired']);
    expect((await run({ Name: 'name', SKU: 'sku' }, [['A', 'A*2']])).rules).toEqual(['id-invalid-chars']);
  });

  it('a dot or slash in a barcode is accepted as it is (the platform takes them)', async () => {
    const r = await run({ Name: 'name', SKU: 'sku', Barcode: 'barcode' }, [['A', 'A1', 'AB/12'], ['B', 'B1', '9.5']]);
    expect(r.col('Barcode')).toEqual(['AB/12', '9.5']);
    expect(r.rules).toEqual([]);
  });

  it('repairIdentifier only answers when the value is clear', () => {
    expect(repairIdentifier('6281036002389|.')).toBe('6281036002389');
    expect(repairIdentifier('\t0.06281071111169')).toBe('6281071111169');
    expect(repairIdentifier('(è&&ç("&-"çà-')).toBe('5711953163906');
    expect(repairIdentifier('S#1')).toBeNull();
    expect(repairIdentifier('[6281036002389]')).toBe('6281036002389');
    expect(repairIdentifier('"A-100"')).toBe('A-100');
    expect(repairIdentifier('12.5')).toBeNull();
    // Inches: the mark goes, but as a cut-off part the user decides on (the user's rule).
    expect(repairIdentifierDetail('12"')).toEqual({ value: '12', trimmed: '"' });
    expect(repairIdentifierDetail('55\'\'')).toEqual({ value: '55', trimmed: "''" });
    expect(repairIdentifierDetail('\'55"')).toEqual({ value: '55', trimmed: '"' });
    expect(repairIdentifier('\'12')).toBe('12'); // Excel's text mark
    expect(repairIdentifier('6281036002389"')).toBe('6281036002389'); // a real barcode: the quote is stray
    expect(repairIdentifier('6281036002389.6281011411021')).toBeNull(); // two barcodes: not clear
    expect(repairIdentifier('TV 55" 6281036002389')).toBeNull(); // a description, not a code
    expect(repairIdentifier('6281036002389\n1234/56')).toBeNull(); // several codes in one cell
    expect(isValidGtin('6281071111169')).toBe(true);
    expect(isValidGtin('6281071111168')).toBe(false);
  });

  it('an unnamed row with a SKU and a retail price above 0 goes up as "منتج بدون اسم – SKU"; otherwise it blocks', async () => {
    const r = await run({ Name: 'name', SKU: 'sku', Price: 'retail_price' }, [['', 'A1', 5], ['', 'A2', ''], ['', '', 7], ['', 'A4', 0], ['', 'A5', '3']], { repairs: true });
    expect(r.col('Name')).toEqual(['منتج بدون اسم – A1', '', '', '', 'منتج بدون اسم – A5']);
    expect([...r.rules].sort()).toEqual(['name-empty', 'name-empty', 'name-empty', 'name-placeholder', 'name-placeholder', 'sku-missing']);
    expect(isNamelessName('منتج بدون اسم – A1')).toBe(true);
    expect(isNamelessName('منتج')).toBe(false);
    expect(isNamelessName('منتج بدون اسمه الحقيقي')).toBe(false);
    expect(RULES['name-placeholder'].severity).toBe('confirm');
  });

  it('the placeholder name carries the FINAL SKU: repaired, and apart for a duplicate', async () => {
    const r = await run({ Name: 'name', SKU: 'sku', Price: 'retail_price' }, [['', '[6281036002389]', 5], ['', 'B1', 5], ['', 'B1', 5]], { repairs: true });
    expect(r.col('SKU')).toEqual(['6281036002389', 'B1', 'B1-1']);
    expect(r.col('Name')).toEqual(['منتج بدون اسم – 6281036002389', 'منتج بدون اسم – B1', 'منتج بدون اسم – B1-1']);
  });

  it('"x" in a yes/no column is never guessed: a question with repairs, an error without', async () => {
    expect(normalizeBoolean('x')).toBe('Invalid');
    const cols = { Name: 'name', SKU: 'sku', Stock: 'stock_mgmt' };
    const asked = await run(cols, [['A', 'A1', 'x'], ['B', 'B1', ' X ']], { repairs: true });
    expect(asked.rules).toEqual(['boolean-x', 'boolean-x']);
    expect(asked.col('Stock')).toEqual(['x', ' X ']);
    expect((await run(cols, [['A', 'A1', 'x']])).rules).toEqual(['boolean-invalid']);
  });

  it('without repairs (the old Files Validation tool) nothing needing a decision is applied', async () => {
    const r = await run({ Name: 'name', SKU: 'sku', Barcode: 'barcode', Price: 'retail_price' }, [['', '[6281036002389]', 'اففحس:ظظ', 5]]);
    expect(r.col('SKU')).toEqual(['[6281036002389]']);
    expect(r.col('Name')).toEqual(['']);
    expect(r.rules).toEqual(expect.arrayContaining(['name-empty', 'id-invalid-chars']));
    expect(r.rules).not.toContain('id-repaired');
    expect(r.errors.map((e) => e.msg).join(' ')).toContain('suggested: 6281036002389');
  });

  it('a price stored as text with Excel\'s apostrophe is a number; a quantity with a unit is flagged and blocks', async () => {
    const r = await run({ Name: 'name', Price: 'retail_price', Qty: 'qty' }, [['A', "'15", '5 حبة'], ['B', '١٢٫٥', 'كثير']]);
    expect(r.col('Price')).toEqual([15, 12.5]);
    expect(r.rules.filter((x) => x.startsWith('number-') && x !== 'number-format')).toEqual(['number-with-unit', 'number-invalid']);
  });

  it('leading zeros make different codes (D7)', async () => {
    const r = await run({ Name: 'name', Barcode: 'barcode' }, [['A', '00123'], ['B', '123']]);
    expect(r.col('Barcode')).toEqual(['00123', '123']);
    expect(r.findings).toEqual([]);
  });

  it('duplicate SKU: the first keeps it, later ones get the next free suffix', async () => {
    const r = await run({ Name: 'name', SKU: 'sku' }, [['A', 'X'], ['B', 'X'], ['C', 'X-1']]);
    expect(r.col('SKU')).toEqual(['X', 'X-2', 'X-1']);
    expect(r.actions[1]).toEqual(['Resolved Duplicate SKU']);
  });

  it('duplicate barcode and barcode = SKU', async () => {
    const r = await run({ Name: 'name', SKU: 'sku', Barcode: 'barcode' }, [['A', 'S1', 'B1'], ['B', 'S2', 'B1'], ['C', 'S3', 'S1']]);
    expect(r.col('Barcode')).toEqual(['B1', 'B1-1', 'S1-1']);
    expect(r.rules).toEqual(['barcode-duplicate', 'barcode-equals-sku']);
  });
});

describe('generated SKUs (no more random numbers)', () => {
  it('are sequential and skip every code already in the file, wherever it appears', async () => {
    const r = await run(
      { Name: 'name', SKU: 'sku', Barcode: 'barcode' },
      [['A', '', ''], ['B', '', ''], ['C', 'Rewaa-1', ''], ['D', 'S4', 'Rewaa-2']],
    );
    // Rewaa-1 is a real SKU further down; Rewaa-2 is a barcode.
    expect(r.col('SKU')).toEqual(['Rewaa-3', 'Rewaa-4', 'Rewaa-1', 'S4']);
    expect(r.actions[0]).toEqual(['Generated Missing SKU']);
  });

  it('are deterministic: the same file gives the same SKUs', async () => {
    const rows = [['A', ''], ['B', '']];
    const a = await run({ Name: 'name', SKU: 'sku' }, rows);
    const b = await run({ Name: 'name', SKU: 'sku' }, rows);
    expect(a.col('SKU')).toEqual(b.col('SKU'));
  });

  it('an empty column named like a pack SKU is not a missing product SKU', async () => {
    const r = await run({ Name: 'name', 'Pack1 SKU': 'sku' }, [['A', '']]);
    expect(r.col('Pack1 SKU')).toEqual(['']);
  });

  it('a missing pack SKU derives from the product SKU, and avoids taken codes', async () => {
    const r = await run(
      { Name: 'name', SKU: 'sku', 'Pack1 Label': 'pack_1_label', 'Pack1 Size': 'pack_1_size', 'Pack1 SKU': 'pack_1_sku' },
      [['A', 'T1', 'Box', 6, ''], ['B', 'T1-P1', 'Box', 6, ''], ['C', 'T3', '', '', '']],
    );
    expect(r.col('Pack1 SKU')).toEqual(['T1-P1-1', 'T1-P1-P1', '']);
    expect(r.actions[0]).toContain('Generated Missing Pack 1 SKU');
  });
});

describe('numbers', () => {
  it('1,234 is a thousand, 12,5 is twelve and a half, Arabic digits are numbers', async () => {
    const r = await run({ Name: 'name', Price: 'retail_price' }, [['A', '1,234'], ['B', '12,5'], ['C', '١٥'], ['D', 9]]);
    expect(r.col('Price')).toEqual([1234, 12.5, 15, 9]);
    expect(r.actions.map((a) => a.length)).toEqual([1, 1, 1, 0]);
  });

  it('a price range is a variable product and blocks; a starting price ("من 10") is taken by decision', async () => {
    const r = await run({ Name: 'name', Price: 'retail_price', Cost: 'cost', Qty: 'qty' }, [
      ['A', '10-20', '', ''], ['B', 'من 10 الى 20 ريال', '', ''], ['C', 'من 10', 'يبدأ من ٧٫٥ ريال', ''], ['D', 'starting from 12 SAR', '', ''], ['E', '', '', 'من 5'],
    ], { repairs: true });
    expect(r.rules).toEqual(['price-range', 'price-range', 'price-from', 'price-from', 'price-from', 'number-invalid']);
    expect(r.col('Price').slice(2, 4)).toEqual([10, 12]);
    expect(r.col('Cost')[2]).toBe(7.5);
    expect(r.errors[0].msg).toContain('variable product');
    // The old Files Validation tool (no repairs) applies nothing.
    expect((await run({ Name: 'name', Price: 'retail_price' }, [['C', 'من 10']], { repairs: false })).rules).toEqual(['number-invalid']);
  });

  it('not a number is an error; a negative becomes 0', async () => {
    const r = await run({ Name: 'name', Qty: 'qty' }, [['A', 'ten'], ['B', '-4']]);
    expect(r.errors[0].msg).toBe('[Qty]: Not a number');
    expect(r.col('Qty')[1]).toBe(0);
    expect(r.actions[1]).toEqual(['Fixed Negative Value (Quantity)']);
  });

  it('a dash means empty; a tiny scientific value is 0; a huge one still blocks', async () => {
    const r = await run({ Name: 'name', Qty: 'qty', Cost: 'buy_price' }, [['A', '-', '1.2E-7'], ['B', '3', '2.5E+1'], ['C', '3.1E+22', '4']]);
    expect(r.col('Qty').slice(0, 2)).toEqual(['', 3]);
    expect(r.col('Cost')).toEqual([0, 25, 4]);
    expect(r.errors.map((e) => e.msg)).toEqual(['[Qty]: Not a number']);
  });

  it('a plain number written as text is stored as a number without a fix entry', async () => {
    const r = await run({ Name: 'name', Price: 'retail_price' }, [['A', '25']]);
    expect(r.col('Price')).toEqual([25]);
    expect(r.actions[0]).toEqual([]);
  });
});

describe('yes/no and tax', () => {
  it('normalizes, blanks Empty, reports invalid', async () => {
    const r = await run({ Name: 'name', Sellable: 'sellable' }, [['A', 'Y'], ['B', ''], ['C', 'perhaps']]);
    expect(r.col('Sellable')).toEqual(['yes', '', 'perhaps']);
    expect(r.rules).toEqual(['boolean-normalized', 'boolean-invalid']);
  });

  it('tax: capitalizes the two valid codes, rejects anything else', async () => {
    const r = await run({ Name: 'name', Tax: 'tax' }, [['A', 's'], ['B', 'S'], ['C', '15%']]);
    expect(r.col('Tax')).toEqual(['S', 'S', '15%']);
    expect(r.rules).toEqual(['tax-normalized', 'tax-invalid']);
  });
});

describe('categories', () => {
  const cols = { Name: 'name', Cat: 'category', Sub: 'subcategory', SubSub: 'sub_subcategory' };

  it('levels cannot share a name', async () => {
    const r = await run(cols, [['A', 'Drinks', 'drinks', '']]);
    expect(r.rules).toEqual(['category-same-name']);
  });

  it('a subcategory needs a parent', async () => {
    const r = await run(cols, [['A', '', 'Hot', ''], ['B', 'Drinks', '', 'Tea']]);
    expect(r.rules).toEqual(['category-missing-parent', 'category-missing-parent']);
  });

  it('a name stays at one level across the file', async () => {
    const r = await run(cols, [['A', 'Drinks', 'Juice', ''], ['B', 'Juice', 'Fresh', '']]);
    expect(r.rules).toEqual(['category-same-name']);
    expect(r.errors[0].rowIndex).toBe(1);
    const ok = await run(cols, [['A', 'Drinks', 'Juice', ''], ['B', 'drinks', 'juice', '']]);
    expect(ok.rules).toEqual([]);
  });

  it('a subcategory cannot move to another parent', async () => {
    const r = await run(cols, [['A', 'Drinks', 'Hot', ''], ['B', 'Food', 'Hot', '']]);
    expect(r.rules).toEqual(['category-parent-conflict']);
    expect(r.errors[0].rowIndex).toBe(1);
  });
});

describe('packs and loss alert', () => {
  it('pack label without size is an error', async () => {
    const r = await run({ Name: 'name', 'Pack1 Label': 'pack_1_label', 'Pack1 Size': 'pack_1_size' }, [['A', 'Box', '']]);
    expect(r.errors[0].msg).toBe('Pack 1 Mismatch: Label and Size must both be present or empty.');
  });

  it('cost above retail (VAT-corrected)', async () => {
    const r = await run({ Name: 'name', Cost: 'cost', Price: 'retail_price' }, [['A', '100', '110'], ['B', '50', '110']]);
    expect(r.errors.map((e) => e.rowIndex)).toEqual([0]);
    expect(r.errors[0].msg).toBe('Loss Alert: Cost (115.00) > Retail (110.00) (VAT Corrected)');
  });
});

describe('result shape', () => {
  it('does not mutate the input and writes errors into the column after the headers', async () => {
    const rows = [['', 'X']];
    const r = await run({ Name: 'name', SKU: 'sku' }, rows);
    expect(rows).toEqual([['', 'X']]);
    expect(r.rows[0][2]).toBe('[Name]: Empty Name');
    expect(r.errors[0].colIndex).toBe(2);
  });

  it('collects suppliers and reports progress', async () => {
    const seen: number[] = [];
    const r = await run({ Name: 'name', Supplier: 'supplier' }, [['A', 'Acme'], ['B', 'Acme'], ['C', 'Beta']], {
      onProgress: (f) => void seen.push(f),
    });
    expect([...r.suppliers]).toEqual(['Acme', 'Beta']);
    expect(seen).toEqual([0]);
  });
});

describe('repairIdentifier — never rewrites an ordinary code (review findings)', () => {
  it('strips a stray quote or apostrophe instead of reading it as a French-keyboard digit', () => {
    for (const v of ["'6281036002389", "6281036002389'", '"6281036002389', '6281036002389(']) {
      expect(repairIdentifier(v)).toBe('6281036002389');
    }
    expect(repairIdentifier("'123456")).toBe('123456');
  });
  it('maps a French-keyboard scan only when it is all symbols and a valid barcode', () => {
    expect(repairIdentifier('100&200')).toBeNull();
    expect(repairIdentifier("12'34'56")).toBeNull();
    expect(repairIdentifier('&é"(-è_')).toBeNull(); // 7 symbols, not a barcode length
  });
  it('stays fast on a huge cell', () => {
    const t = Date.now();
    expect(repairIdentifier(`[${' '.repeat(30000)}!`)).toBeNull();
    expect(Date.now() - t).toBeLessThan(100);
  });
});

describe('generated SKUs ignore letter case', () => {
  it('never generates a code that differs from a file code only by case', async () => {
    const { headers, mapping } = setup({ Name: 'name', SKU: 'sku', Price: 'retail_price' });
    const res = await validateRows([['Tea', '', 5], ['Coffee', 'rewaa-1', 9]], headers, mapping, OPTS);
    expect(String(res.rows[0][1]).toLowerCase()).not.toBe('rewaa-1');
  });
});
