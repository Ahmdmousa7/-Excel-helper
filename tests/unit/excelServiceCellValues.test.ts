import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { getSheetData, usedRange, sheetFirstRow } from '../../services/excelService';

/**
 * TD-038 regression, driven through the REAL `getSheetData` against a REAL file.
 *
 * `tests/unit/cellText.test.ts` covers the per-cell rule in isolation. This
 * covers the thing that actually broke: the whole path from a committed `.xlsx`
 * to the array the tools index into. A unit test on the helper would have passed
 * happily while `getSheetData` still reached for `w`.
 *
 * The wrong values asserted against below are not invented — they are the
 * verbatim output of the pre-fix implementation on this exact file, recorded in
 * tests/fixtures/README.md. Reverting the fix fails these by name.
 */

const FIXTURE = join(__dirname, '..', 'fixtures', 'scientific-notation-barcodes.xlsx');

/**
 * Parsed with the SAME options production uses.
 *
 * `readExcelFile` and `fetchGoogleSheet` both call
 * `XLSX.read(uint8, { type: 'array', raw: true })`, and whether `cell.w` is even
 * populated is a function of the parse options — which is the field this whole
 * bug turns on. `{ type: 'buffer' }` happens to produce identical cells here
 * (checked), but a test whose value is "it drives the path that actually broke"
 * should not diverge from that path at the very first step.
 */
function loadFixture() {
  return XLSX.read(new Uint8Array(readFileSync(FIXTURE)), { type: 'array', raw: true });
}

/** SKU -> [true barcode, the wrong value the old code produced] */
const CASES: Array<[string, string, string | null]> = [
  ['COMP-001', '1234567890123', '1234570000000'],
  ['COMP-002', '1234567890123456', '1234570000000000'],
  ['COMP-003', '9876543210987', '9876540000000'],
  // 11 digits — under Excel's 12-digit scientific threshold, so it was never
  // corrupted. Included because it is why spot-checking a short barcode made the
  // bug look absent.
  ['COMP-004', '12345678901', null],
  ['000456', '1112223334445', '1112220000000'],
  ['AB-0012-X', '5556667778889', '5556670000000'],
];

describe('getSheetData preserves long barcodes (TD-038)', () => {
  // Loaded in beforeAll, not in the describe body. At collection time a throw —
  // a missing fixture, corrupt bytes, a future `getSheetData` change — surfaces
  // as a whole-file collection error, which skips the shape guard below and
  // reports something far less useful than "the fixture could not be read".
  let rows: string[][];
  let numberCol: number;
  let textCol: number;
  let byKey: Map<string, string[]>;

  beforeAll(() => {
    rows = getSheetData(loadFixture(), 'Composite') as string[][];
    numberCol = rows[0].indexOf('Barcode (stored as number)');
    textCol = rows[0].indexOf('Barcode (stored as text)');
    byKey = new Map(rows.slice(1).map((r) => [String(r[0]), r]));
  });

  it('reads the fixture and finds the expected shape', () => {
    // Guards the test itself: if the fixture or the header text ever changes,
    // fail here rather than silently asserting on undefined columns.
    expect(numberCol, 'number-barcode column not found').toBeGreaterThan(-1);
    expect(textCol, 'text-barcode column not found').toBeGreaterThan(-1);
    expect(byKey.size).toBe(CASES.length);
  });

  for (const [sku, expected, oldWrong] of CASES) {
    it(`${sku}: returns the stored barcode, not the scientific display`, () => {
      const row = byKey.get(sku);
      expect(row, `row ${sku} missing from the fixture`).toBeTruthy();
      expect(row![numberCol]).toBe(expected);
    });

    if (oldWrong) {
      it(`${sku}: never returns the pre-fix value ${oldWrong}`, () => {
        const got = byKey.get(sku)![numberCol];
        expect(got).not.toBe(oldWrong);
        // Belt and braces: the failure mode was a rounded value, so assert the
        // full digit count survived rather than only that one string differs.
        expect(got).toHaveLength(expected.length);
      });
    }
  }

  it('agrees with the same digits stored as text', () => {
    // The strongest available oracle: column C holds each barcode as text, which
    // Excel never mangles. Number and text columns must now match exactly.
    for (const [sku] of CASES) {
      const row = byKey.get(sku)!;
      expect(row[numberCol], `${sku}: number and text forms disagree`)
        .toBe(row[textCol]);
    }
  });

  it('never emits scientific notation anywhere in the sheet', () => {
    const sci = /^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/;
    for (const row of rows) {
      for (const cell of row) {
        expect(sci.test(String(cell).trim()), `scientific notation leaked: ${cell}`)
          .toBe(false);
      }
    }
  });
});

describe('getSheetData does not regress the cases that always worked', () => {
  let rows: string[][];
  let byKey: Map<string, string[]>;

  beforeAll(() => {
    rows = getSheetData(loadFixture(), 'Composite') as string[][];
    byKey = new Map(rows.slice(1).map((r) => [String(r[0]), r]));
  });

  it('keeps a leading-zero SKU as text', () => {
    // Text cells were always returned verbatim; this asserts the fix did not
    // start coercing them to numbers.
    expect(byKey.has('000456')).toBe(true);
  });

  it('keeps an alphanumeric SKU intact', () => {
    expect(byKey.has('AB-0012-X')).toBe(true);
  });

  it('does not round prices to three decimal places', () => {
    // The second defect in the old code: toLocaleString without
    // maximumFractionDigits turned 1234.5678 into "1234.568".
    const priceCol = rows[0].indexOf('Price');
    expect(priceCol).toBeGreaterThan(-1);
    expect(byKey.get('COMP-001')![priceCol]).toBe('1234.5678');
  });

  it('returns the other sheet independently', () => {
    const raw = getSheetData(loadFixture(), 'Raw') as string[][];
    expect(raw[0]).toEqual(['SKU', 'Cost']);
    expect(raw.length).toBe(3);
  });

  it('returns an empty array for a sheet that does not exist', () => {
    expect(getSheetData(loadFixture(), 'NoSuchSheet')).toEqual([]);
  });
});

describe('the in-code builder matches the committed fixture', () => {
  it('produces the same cells, so neither form can drift from the other', async () => {
    // tests/fixtures/README.md claims the builder is "verified cell-for-cell
    // identical". That claim rested on a one-time manual check, which is not a
    // claim a reader can rely on six months from now. This makes it continuous.
    const { makeScientificNotationXlsx } = await import('../../e2e/helpers/makeFiles');
    const built = XLSX.read(new Uint8Array(makeScientificNotationXlsx().buffer), {
      type: 'array',
      raw: true,
    });

    for (const sheet of ['Composite', 'Raw']) {
      const fromBuilder = XLSX.utils.sheet_to_json(built.Sheets[sheet], {
        header: 1, defval: '', raw: true,
      });
      const fromFile = XLSX.utils.sheet_to_json(loadFixture().Sheets[sheet], {
        header: 1, defval: '', raw: true,
      });
      expect(fromBuilder, `sheet ${sheet} differs`).toEqual(fromFile);
    }
  });
});

describe('raw mode is untouched', () => {
  it('still returns numbers as numbers', () => {
    // Compare, Merge, Dedupe, Duplicates and Clean pass raw:true and do
    // arithmetic on the result. The fix must not have turned those into strings.
    const rows = getSheetData(loadFixture(), 'Composite', true) as unknown[][];
    const priceCol = (rows[0] as string[]).indexOf('Price');
    const comp001 = rows.slice(1).find((r) => r[0] === 'COMP-001')!;
    expect(typeof comp001[priceCol]).toBe('number');
    expect(comp001[priceCol]).toBe(1234.5678);
  });

  it('carries the full barcode digits, since raw values never held the display text', () => {
    const rows = getSheetData(loadFixture(), 'Composite', true) as unknown[][];
    const numberCol = (rows[0] as string[]).indexOf('Barcode (stored as number)');
    const comp001 = rows.slice(1).find((r) => r[0] === 'COMP-001')!;
    expect(String(comp001[numberCol])).toBe('1234567890123');
  });
});

describe('getSheetData — declared range far beyond the data', () => {
  it('reads only up to the last filled cell, keeping positions', () => {
    const ws: any = XLSX.utils.aoa_to_sheet([[null, 'Name'], [null, 'Tea']]);
    ws['!ref'] = 'A1:O1048472';
    ws['C900000'] = { t: 'z' }; // a formatted, empty cell
    const wb = { SheetNames: ['S'], Sheets: { S: ws } };
    expect(usedRange(ws)).toBe('A1:B2');
    expect(getSheetData(wb, 'S', true)).toEqual([['', 'Name'], ['', 'Tea']]);
  });
});

describe('usedRange — sheets with nothing but formatting', () => {
  it('reads one cell, not the declared million rows', () => {
    const ws: any = { '!ref': 'A1:O1048472' };
    for (let i = 1; i <= 50; i++) ws[`A${i}`] = { t: 'z' };
    expect(usedRange(ws)).toBe('A1');
    const t = Date.now();
    getSheetData({ SheetNames: ['S'], Sheets: { S: ws } }, 'S', true);
    expect(Date.now() - t).toBeLessThan(500);
  });
  it('an empty-string cell does not extend the range', () => {
    const ws: any = XLSX.utils.aoa_to_sheet([['Name'], ['Tea']]);
    ws['!ref'] = 'A1:D5000';
    ws['D5000'] = { t: 's', v: '' };
    expect(usedRange(ws)).toBe('A1:A2');
  });
});

describe('sheetFirstRow — row numbers match Excel', () => {
  it('is the row the read starts at', () => {
    // Some writers declare the range from the first filled cell (`B3:C4`), not A1.
    const ws = XLSX.utils.aoa_to_sheet([['Name', 'SKU'], ['Tea', 'A1']], { origin: 'B3' } as XLSX.AOA2SheetOpts);
    ws['!ref'] = 'B3:C4';
    const wb = { Sheets: { S: ws }, SheetNames: ['S'] };
    expect(sheetFirstRow(wb, 'S')).toBe(2);
    expect(getSheetData(wb, 'S', true)[0]).toEqual(['Name', 'SKU']);
    expect(sheetFirstRow(wb, 'missing')).toBe(0);
  });
});
