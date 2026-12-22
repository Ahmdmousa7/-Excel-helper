import { describe, expect, it } from 'vitest';
import {
  toValidationMapping, applyEdits, runChecks, groupFindings, finalRows, readiness, decisionFor, issueReport,
  NO_DECISIONS, NO_EDITS, NEEDS_DECISION, BLOCKS_WHEN_REJECTED, cellKey, countNameless, type CheckInput,
  withoutCodeDecisions,
} from '../../../utils/core/review';
import {
  isValidVatNumber, readTaxMark, taxMarks, summarizeTaxColumn, knownVat, planTax, TAX_OOS, TAX_S, ZOHO_NOTE,
} from '../../../utils/core/tax';

// Synthetic data only.
const headers = ['الاسم', 'SKU', 'السعر', 'التكلفة', 'التصنيف', 'التصنيف الفرعي'];
const fields = { name: [0], sku: [1], retail_price: [2], cost: [3], category: [4], subcategory: [5] };
const rows: unknown[][] = [
  ['شاي كرك', '', '5', '2', 'مشروبات', 'ساخن'],          // 0: missing SKU
  ['برجر - كبير', 'B-1', '25', '10', 'وجبات', 'برجر'],   // 1: hyphen (variable only)
  ['', 'X-1', '', '1', 'مشروبات', 'ساخن'],               // 2: empty name, no price (block)
  ['ماء\nصغير', 'B-1', '1,250.5', '0.5', 'مياه', 'مياه صغيرة'], // 3: line break, dup SKU, number format
  ['كيك', 'K-1', '18', '23', 'حلا', 'ساخن'],             // 4: loss + subcategory under two parents (block)
];
const input: CheckInput = { rows, headers, fields, variableRows: new Set([1]) };

describe('toValidationMapping', () => {
  it('renames packs, drops tax and unknown fields', () => {
    expect(toValidationMapping({ name: [0], pack1_sku: [3], pack2_label: [4], pack4_sku: [9], tax: [5], option1_value: [6], brand: [7] }))
      .toEqual({ name: [0], pack_1_sku: [3], pack_2_label: [4] });
  });
});

describe('applyEdits', () => {
  it('copies and applies typed values', () => {
    const out = applyEdits(rows, { cells: { [cellKey(2, 0)]: 'ماء صحتين' }, deleted: [] });
    expect(out[2][0]).toBe('ماء صحتين');
    expect(rows[2][0]).toBe('');
  });
});

describe('runChecks + groupFindings', () => {
  it('groups by rule, worst first', async () => {
    const run = await runChecks(input);
    const groups = groupFindings(run);
    const rules = groups.map((g) => g.rule);
    expect(groups[0].severity).toBe('block');
    expect(rules).toEqual(expect.arrayContaining(['name-empty', 'category-parent-conflict', 'sku-missing', 'sku-duplicate', 'loss-alert', 'name-line-break', 'name-hyphen-variable', 'number-format']));
    const sevs = groups.map((g) => g.severity);
    expect(sevs.indexOf('auto')).toBeGreaterThan(sevs.lastIndexOf('block'));
    expect(groups.find((g) => g.rule === 'loss-alert')!.changes).toBe(false);
    expect(groups.find((g) => g.rule === 'sku-missing')!.changes).toBe(true);
  });

  it('replaces hyphens in variable rows only', async () => {
    const run = await runChecks({ ...input, rows: [...rows, ['عصير - برتقال', 'J-1', '9', '3', 'مشروبات', 'بارد']] });
    expect(run.result.rows[1][0]).not.toContain('-');
    expect(run.result.rows[5][0]).toBe('عصير - برتقال');
  });

  it('an edit fixes a blocking issue; a deleted row is not checked', async () => {
    const edits = { cells: { [cellKey(2, 0)]: 'ماء صحتين' }, deleted: [4] };
    const groups = groupFindings(await runChecks(input, edits));
    expect(groups.some((g) => g.severity === 'block')).toBe(false);
    expect(readiness(groups, rows.length, edits)).toMatchObject({ rows: 4, block: 0, ready: false });
    // Generated and suffixed codes wait for an explicit decision.
    const all = { rules: Object.fromEntries([...NEEDS_DECISION].map((r) => [r, 'accept' as const])), rows: {} };
    expect(readiness(groups, rows.length, edits, all)).toMatchObject({ pending: 0, ready: true });
  });

  it('a deleted row frees its SKU', async () => {
    const run = await runChecks(input, { cells: {}, deleted: [1] });
    expect(groupFindings(run).some((g) => g.rule === 'sku-duplicate')).toBe(false);
  });
});

describe('decisions and finalRows', () => {
  it('keeps every fix by default, without the error column and deleted rows', async () => {
    const run = await runChecks(input);
    const out = finalRows(run, headers.length, NO_DECISIONS, { cells: {}, deleted: [2] });
    expect(out.source).toEqual([0, 1, 3, 4]);
    expect(out.rows.every((r) => r.length === headers.length)).toBe(true);
    expect(out.rows[0][1]).toBe('Rewaa-1');
    expect(out.rows[2][0]).toBe('ماء صغير');
    expect(out.rows[2][2]).toBe(1250.5);
  });

  it('a rejected rule restores the client value', async () => {
    const run = await runChecks(input);
    const out = finalRows(run, headers.length, { rules: { 'sku-missing': 'reject', 'number-format': 'reject' }, rows: {} });
    expect(out.rows[0][1]).toBe('Rewaa-1'); // a generated SKU is information: never undone
    expect(out.rows[3][2]).toBe('1,250.5');
  });

  it('a per-row decision overrides the rule', async () => {
    const run = await runChecks(input);
    const d = { rules: { 'sku-missing': 'reject' as const }, rows: { 'sku-missing:0': 'accept' as const } };
    expect(decisionFor(d, 'sku-missing', 0)).toBe('accept');
    expect(finalRows(run, headers.length, d).rows[0][1]).toBe('Rewaa-1');
  });

  it('blocking rules are never rejected', () => {
    expect(decisionFor({ rules: { 'name-empty': 'reject' }, rows: {} }, 'name-empty', 2)).toBe('accept');
  });

  it('undoing one of two fixes on a name keeps the other', async () => {
    const r = [['شاي -\nكرك', 'T-1', '5', '2', 'مشروبات', 'ساخن']];
    const run = await runChecks({ rows: r, headers, fields, variableRows: new Set([0]) });
    const keepBreakFix = finalRows(run, headers.length, { rules: { 'name-hyphen-variable': 'reject' }, rows: {} });
    expect(keepBreakFix.rows[0][0]).toBe('شاي - كرك');
    const keepHyphenFix = finalRows(run, headers.length, { rules: { 'name-line-break': 'reject' }, rows: {} });
    // The variable-safe name has no line breaks either: Rewaa rejects both.
    expect(keepHyphenFix.rows[0][0]).toBe('شاي | كرك');
  });
});

describe('issueReport', () => {
  it('one line per finding, with Excel row numbers', async () => {
    const run = await runChecks(input);
    const groups = groupFindings(run);
    const rep = issueReport(run, groups, headers, NO_DECISIONS, 'ar', (r) => r + 2);
    expect(rep[0][0]).toBe('الصف');
    expect(rep.length - 1).toBe(run.result.findings.length);
    expect(rep.find((l) => l[1] === 'اسم المنتج فاضي')![0]).toBe(4);
  });
});

describe('tax', () => {
  it('validates Saudi VAT numbers', () => {
    expect(isValidVatNumber('300000000000003')).toBe(true);
    expect(isValidVatNumber('٣٠٠٠٠٠٠٠٠٠٠٠٠٠٣')).toBe(true);
    expect(isValidVatNumber('300 000 000 000 003')).toBe(true);
    expect(isValidVatNumber('30000000000000')).toBe(false);
    expect(isValidVatNumber('100000000000003')).toBe(false);
    expect(isValidVatNumber('')).toBe(false);
  });

  it('reads what clients write in a tax column', () => {
    expect(['S', 's', 'VATEX-SA-OOS', 'نعم', 'yes', '15%', '0.15', 'لا', 'no', '0', '', 'معفي', 'abc'].map(readTaxMark))
      .toEqual(['S', 'S', 'OOS', 'yes', 'yes', 'yes', 'yes', 'no', 'no', 'no', 'empty', 'no', 'invalid']);
  });

  it('marks follow the user\'s edits; deleted rows are empty and not counted', () => {
    const rows = [['a', 'خارج النطاق'], ['b', 'OOS'], ['c', 'نعم']];
    const edits = { cells: { '1:1': 'نعم' }, deleted: [0] };
    expect(taxMarks(rows, [1], edits)).toEqual(['empty', 'yes', 'yes']);
    expect(summarizeTaxColumn(rows, [1], edits).counts).toMatchObject({ OOS: 0, yes: 2, empty: 0 });
    expect(planTax({ sources: { platform: '300000000000003' }, marks: taxMarks(rows, [1], edits), lang: 'ar' }).ready).toBe(true);
  });

  it('"out of scope" in Arabic is the OOS mark', () => {
    expect(['خارج النطاق', 'خارج  نطاق الضريبة', 'خارج نطاق الضريبه', 'خارج النطاق الضريبي', 'خارج نطاق ضريبة', ' خارج النطاق ', 'خارج'].map(readTaxMark)).toEqual(['OOS', 'OOS', 'OOS', 'OOS', 'OOS', 'OOS', 'invalid']);
  });

  it('summarizes the column; the first non-empty column wins', () => {
    const r = [['نعم', ''], ['', 'لا'], ['', ''], ['S', 'لا']];
    expect(taxMarks(r, [0, 1])).toEqual(['yes', 'no', 'empty', 'S']);
    expect(summarizeTaxColumn(r, [0, 1]).counts).toMatchObject({ yes: 1, no: 1, empty: 1, S: 1 });
    expect(summarizeTaxColumn(r, []).hasColumn).toBe(false);
  });

  it('a VAT number on the task decides: S', () => {
    expect(knownVat({ task: 'x', platform: '300000000000003' })).toBe('300000000000003');
    const plan = planTax({ sources: { task: '311111111111113' }, marks: ['empty', 'yes'] });
    expect(plan).toMatchObject({ ready: true, vat: '311111111111113', from: 'task', codes: [TAX_S, TAX_S] });
  });

  it('no VAT number and no decision: upload blocked — never assumes OOS', () => {
    expect(planTax({ sources: {}, marks: ['empty'] })).toMatchObject({ ready: false, blocked: 'no-decision' });
  });

  it('ask the customer: blocked, Zoho note and FLAG', () => {
    expect(planTax({ sources: {}, decision: { kind: 'ask' }, marks: [] }))
      .toEqual({ ready: false, blocked: 'waiting-customer', zohoNote: ZOHO_NOTE.ar, flag: true });
  });

  it('typed VAT number: must be valid; "no" products are S too; an explicit OOS waits for the user', () => {
    expect(planTax({ sources: {}, decision: { kind: 'vat', number: '123' }, marks: [] }).blocked).toBe('invalid-vat');
    const marks = ['yes', 'no', 'empty', 'OOS'] as const;
    const vat = { kind: 'vat' as const, number: '300000000000003' };
    expect(planTax({ sources: {}, decision: vat, marks: [...marks] })).toMatchObject({ ready: false, blocked: 'oos-choice' });
    expect(planTax({ sources: {}, decision: vat, marks: [...marks], explicitOos: 'oos' })).toMatchObject({ ready: true, codes: [TAX_S, TAX_S, TAX_S, TAX_OOS], explicitOos: { count: 1, as: 'oos' } });
    expect(planTax({ sources: {}, decision: vat, marks: [...marks], explicitOos: 's' }).codes).toEqual([TAX_S, TAX_S, TAX_S, TAX_S]);
    expect(planTax({ sources: {}, decision: vat, marks: ['yes', 'no'] })).toMatchObject({ ready: true });
    expect(planTax({ sources: {}, decision: { kind: 'oos' }, marks: [...marks] }).ready).toBe(true); // not registered: no question
  });

  it('not subject to tax: every product OOS', () => {
    expect(planTax({ sources: {}, decision: { kind: 'oos' }, marks: ['S', 'yes'] }).codes).toEqual([TAX_OOS, TAX_OOS]);
  });
});

describe('NO_EDITS', () => {
  it('is empty', () => expect(NO_EDITS).toEqual({ cells: {}, deleted: [] }));
});

describe('rejecting a fix that replaced a block (review findings)', () => {
  const h = ['Name', 'SKU', 'Price'];
  const f = { name: [0], sku: [1], retail_price: [2] };
  const rej = (rule: string, row: number) => ({ rules: {}, rows: { [`${rule}:${row}`]: 'reject' as const } });

  it('a rejected placeholder name or repaired code blocks the sheet', async () => {
    const run = await runChecks({ rows: [['', 'A1', 5], ['Tea', "'6281036002389", 7]], headers: h, fields: f });
    const groups = groupFindings(run);
    const accepted = { rules: { 'name-placeholder': 'accept' as const, 'id-repaired': 'accept' as const }, rows: {} };
    expect(readiness(groups, 2).pending).toBe(2);
    expect(readiness(groups, 2, NO_EDITS, accepted).ready).toBe(true);
    expect(readiness(groups, 2, NO_EDITS, rej('name-placeholder', 0)).ready).toBe(false);
    expect(readiness(groups, 2, NO_EDITS, rej('id-repaired', 1)).block).toBe(1);
  });

  it('rejecting a later fix keeps the repaired code', async () => {
    const run = await runChecks({ rows: [['A', 'B1', 5], ['B', '[B1]', 6]], headers: h, fields: f });
    const fin = finalRows(run, h.length, rej('sku-duplicate', 1));
    expect(fin.rows[1][1]).toBe('B1');
  });

  it('a rejected duplicate-SKU suffix blocks: two products with one SKU do not upload', async () => {
    const run = await runChecks({ rows: [['A', 'B1', 5], ['B', 'B1', 6]], headers: h, fields: f });
    const groups = groupFindings(run);
    expect(readiness(groups, 2, NO_EDITS, { rules: { 'sku-duplicate': 'accept' }, rows: {} }).ready).toBe(true);
    expect(readiness(groups, 2, NO_EDITS, { rules: { 'sku-duplicate': 'reject' }, rows: {} }).block).toBe(1);
  });

  it('a rejected duplicate-barcode suffix blocks too', async () => {
    const run = await runChecks({ rows: [['A', 'A1', 5, '6281036002389'], ['B', 'B1', 6, '6281036002389']], headers: [...h, 'Barcode'], fields: { ...f, barcode: [3] } });
    const groups = groupFindings(run);
    expect(groups.map((g) => g.rule)).toContain('barcode-duplicate');
    expect(readiness(groups, 2, NO_EDITS, { rules: { 'barcode-duplicate': 'accept' }, rows: {} }).block).toBe(0);
    expect(readiness(groups, 2, NO_EDITS, { rules: { 'barcode-duplicate': 'reject' }, rows: {} }).block).toBe(1);
  });

  it('a generated SKU is information: nothing to decide, never pending, never undone', async () => {
    const run = await runChecks({ rows: [['A', '', 5]], headers: h, fields: f });
    const groups = groupFindings(run);
    expect(groups.find((g) => g.rule === 'sku-missing')?.severity).toBe('auto');
    const r = readiness(groups, 1, NO_EDITS, NO_DECISIONS);
    expect([r.pending, r.block, r.ready]).toEqual([0, 0, true]);
    expect(readiness(groups, 1, NO_EDITS, { rules: { 'sku-missing': 'reject' }, rows: {} }).block).toBe(0);
    expect(issueReport(run, groups, h, NO_DECISIONS, 'ar', (x) => x + 2).slice(1).map((l) => l[6])).toEqual(['تلقائي']);
  });

  it('the report says "waiting" for an undecided fix, never "accepted"', async () => {
    const run = await runChecks({ rows: [['', 'A1', 5]], headers: h, fields: f });
    const groups = groupFindings(run);
    expect(issueReport(run, groups, h, NO_DECISIONS, 'en', (x) => x + 2).slice(1).map((l) => l[6])).toEqual(['⏳ Waiting for a decision']);
    expect(issueReport(run, groups, h, { rules: { 'name-placeholder': 'accept' }, rows: {} }, 'en', (x) => x + 2).slice(1).map((l) => l[6])).toEqual(['Accepted']);
  });

  it('every decision rule except "x" and an ingredient match blocks when rejected', () => {
    expect([...BLOCKS_WHEN_REJECTED].sort()).toEqual([...NEEDS_DECISION].filter((r) => r !== 'boolean-x' && r !== 'ingredient-near-match').sort());
  });

  it('a rejected generated pack SKU blocks (it still needs a decision)', async () => {
    const run = await runChecks({
      rows: [['A', 'A1', 5, 'Box', 6, '']],
      headers: [...h, 'Pack1 Label', 'Pack1 Size', 'Pack1 SKU'],
      fields: { ...f, pack_1_label: [3], pack_1_size: [4], pack_1_sku: [5] },
    });
    const groups = groupFindings(run);
    expect(groups.map((g) => g.rule)).toContain('pack-sku-missing');
    expect(readiness(groups, 1, NO_EDITS, NO_DECISIONS).pending).toBe(1);
    expect(readiness(groups, 1, NO_EDITS, { rules: { 'pack-sku-missing': 'accept' }, rows: {} }).block).toBe(0);
    expect(readiness(groups, 1, NO_EDITS, { rules: { 'pack-sku-missing': 'reject' }, rows: {} }).block).toBe(1);
  });

  it('a rejected barcode-equals-SKU suffix blocks too', async () => {
    const run = await runChecks({ rows: [['A', 'A1', 5, ''], ['B', 'B1', 6, 'A1']], headers: [...h, 'Barcode'], fields: { ...f, barcode: [3] } });
    const groups = groupFindings(run);
    expect(groups.map((g) => g.rule)).toContain('barcode-equals-sku');
    expect(readiness(groups, 2, NO_EDITS, { rules: { 'barcode-equals-sku': 'accept' }, rows: {} }).block).toBe(0);
    expect(readiness(groups, 2, NO_EDITS, { rules: { 'barcode-equals-sku': 'reject' }, rows: {} }).block).toBe(1);
  });

  it('a repair that cut part of the code off waits for its own decision, and rejecting it blocks', async () => {
    const run = await runChecks({ rows: [['A', '6281011411021:2', 5]], headers: h, fields: f });
    const groups = groupFindings(run);
    expect(groups.map((g) => g.rule)).toEqual(['id-repaired-trimmed']);
    expect(readiness(groups, 1).pending).toBe(1);
    expect(readiness(groups, 1, NO_EDITS, rej('id-repaired-trimmed', 0)).block).toBe(1);
    expect(finalRows(run, h.length, { rules: { 'id-repaired-trimmed': 'accept' }, rows: {} }).rows[0][1]).toBe('6281011411021');
  });

  it('a dot or slash in a SKU: kept on a simple product; on a variable product it becomes "-" and waits for a decision', async () => {
    const simple = await runChecks({ rows: [['A', 'A.123', 5], ['B', '12/5', 5]], headers: h, fields: f });
    expect(groupFindings(simple)).toEqual([]);
    const variable = await runChecks({ rows: [['A', 'A.12/3', 5]], headers: h, fields: f, variableRows: new Set([0]) });
    const groups = groupFindings(variable);
    expect(groups.map((g) => g.rule)).toEqual(['sku-variable-chars']);
    expect(readiness(groups, 1).pending).toBe(1);
    expect(readiness(groups, 1, NO_EDITS, rej('sku-variable-chars', 0)).block).toBe(1);
    expect(finalRows(variable, h.length, { rules: { 'sku-variable-chars': 'accept' }, rows: {} }).rows[0][1]).toBe('A-12-3');
    // A pack SKU of a variable product follows the same rule.
    const hp = ['Name', 'SKU', 'Price', 'Pack 1 SKU'];
    const pack = await runChecks({ rows: [['A', 'A1', 5, 'P.1']], headers: hp, fields: { name: [0], sku: [1], retail_price: [2], pack_1_sku: [3] }, variableRows: new Set([0]) });
    expect(groupFindings(pack).map((g) => g.rule)).toContain('sku-variable-chars');
  });

  it('a subcategory without a main category moves up a level, by decision; rejecting it blocks', async () => {
    const hc = ['Name', 'SKU', 'Price', 'Cat', 'Sub', 'SubSub'];
    const fc = { name: [0], sku: [1], retail_price: [2], category: [3], subcategory: [4], sub_subcategory: [5] };
    const run = await runChecks({ rows: [['A', 'A1', 5, '', 'مشروبات', 'باردة'], ['B', 'B1', 5, 'حلا', 'كيك', '']], headers: hc, fields: fc });
    const groups = groupFindings(run);
    expect(groups.map((g) => g.rule)).toEqual(['category-promoted']);
    expect(groups[0].rows).toEqual([0]);
    expect(readiness(groups, 2).pending).toBe(1);
    const kept = finalRows(run, hc.length, { rules: { 'category-promoted': 'accept' }, rows: {} }).rows[0];
    expect(kept.slice(3)).toEqual(['مشروبات', 'باردة', '']);
    const back = finalRows(run, hc.length, rej('category-promoted', 0)).rows[0];
    expect(back.slice(3)).toEqual(['', 'مشروبات', 'باردة']);
    expect(readiness(groups, 2, NO_EDITS, rej('category-promoted', 0)).block).toBe(1);
    // Moved up onto a name that is a subcategory in another row: Rewaa keeps a name at one level.
    const clash = await runChecks({ rows: [['A', 'A1', 5, 'مشروبات', 'عصير', ''], ['B', 'B1', 5, '', 'عصير', '']], headers: hc, fields: fc });
    expect(groupFindings(clash).map((g) => g.rule).sort()).toEqual(['category-promoted', 'category-same-name']);
  });

  it('the placeholder name carries the SKU into the output', async () => {
    const run = await runChecks({ rows: [['', 'A-17', 5]], headers: h, fields: f });
    expect(finalRows(run, h.length, { rules: { 'name-placeholder': 'accept' }, rows: {} }).rows[0][0]).toBe('منتج بدون اسم – A-17');
  });
});

describe('output sheet facts', () => {
  it('counts the products the tool named', () => {
    expect(countNameless({ headers: ['Name'], fields: { name: [0] }, rows: [['منتج بدون اسم – A-17'], ['Tea'], null] })).toBe(1);
  });
});

describe('withoutCodeDecisions', () => {
  it('drops code-fix decisions (rule and row) after a remap, keeps the others', () => {
    const d = withoutCodeDecisions({
      rules: { 'id-repaired': 'accept', 'barcode-duplicate': 'reject', 'name-line-break': 'reject' },
      rows: { 'sku-duplicate:3': 'accept', 'name-hyphen-variable:2': 'reject' },
    });
    expect(d).toEqual({ rules: { 'name-line-break': 'reject' }, rows: { 'name-hyphen-variable:2': 'reject' } });
  });
});
