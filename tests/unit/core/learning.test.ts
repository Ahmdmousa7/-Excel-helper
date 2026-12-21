import { describe, expect, it } from 'vitest';
import {
  EMPTY_LEARNING, messageKey, hashText, normValue, clientKey, maxFromMessage, fieldFromMessage, guessField,
  matchRule, fixFor, groupRejections, teach, recordUpload, countFixed, setRule, removeRule, setBuiltin, dismissInbox,
  learnedFixes, recordAlias, aliasesFor, removeAlias, exportRules, importRules, parseStore, rejectionRates, type LearningStore,
} from '../../../utils/core/learning';
import { mapColumns } from '../../../utils/core/mapping';

const NOW = new Date('2026-12-16T10:00:00Z');
const unitRule = (s: LearningStore = EMPTY_LEARNING, scope = 'all') => teach(s, {
  key: messageKey('Unit of measure is invalid'), sample: 'Unit of measure is invalid', field: 'unit', fix: 'replace',
  map: { 'حبة': 'Piece', 'حبه': 'Piece', 'كرتون': 'Box' }, explain: 'وحدة القياس من وحدات رواء', scope, rows: 4,
}, NOW);

describe('messages', () => {
  it('one key for the same message with different rows', () => {
    expect(messageKey('Product already exists (SKU: N-9)')).toBe(messageKey('Product already exists (SKU: AB-1234)'));
    expect(messageKey('Sku must be unique: X1')).toBe(messageKey('Sku must be unique: Y-22'));
    expect(messageKey('Product name must not exceed 100 characters')).toBe('product name must not exceed # characters');
    expect(messageKey('Unit of measure is invalid')).not.toBe(messageKey('Barcode already exists'));
  });
  it('limits and fields from the words', () => {
    expect(maxFromMessage('Product name must not exceed 100 characters')).toBe(100);
    expect(maxFromMessage('Name is longer than 60')).toBe(60);
    expect(maxFromMessage('Unit of measure is invalid')).toBeUndefined();
    expect(fieldFromMessage('Unit of measure is invalid')).toBe('unit');
    expect(fieldFromMessage('Retail price must be a number')).toBe('retail_price');
    expect(fieldFromMessage('Brand X not found')).toBe('brand');
  });
  it('hashes and normalised values', () => {
    expect(hashText('abc')).toBe(hashText('abc'));
    expect(hashText('abc')).not.toBe(hashText('abd'));
    expect(normValue('  حبة ')).toBe(normValue('حبه'));
    expect(normValue('أحمر')).toBe(normValue('احمر'));
    expect(clientKey('A@B.com')).toBe(clientKey('a@b.com '));
    expect(clientKey('')).toBe('');
    expect(clientKey('x@y.com')).not.toContain('@');
  });
});

describe('the column of a new message', () => {
  const accepted = [{ unit: 'Piece', name: 'a' }, { unit: 'Box', name: 'b' }];
  it('the column only the rejected rows share', () => {
    expect(guessField('Something is invalid', [{ unit: 'حبة', name: 'c' }, { unit: 'كرتون', name: 'a' }], accepted, ['unit', 'name'])).toBe('unit');
  });
  it('the message words win', () => {
    expect(guessField('Unit of measure is invalid', [{ unit: 'Piece', name: 'zz' }], accepted, ['unit', 'name'])).toBe('unit');
  });
  it('names and SKUs never count (they differ on every row)', () => {
    const ok = [{ name: 'a', sku: 'A1', category: 'مشروبات' }, { name: 'b', sku: 'B1', category: 'مشروبات' }];
    expect(guessField('Value is not allowed here', [{ name: 'c', sku: 'C1', category: 'قديم' }, { name: 'd', sku: 'D1', category: 'قديم' }], ok, ['name', 'sku', 'category'])).toBe('category');
  });
  it('none when nothing stands out', () => {
    expect(guessField('Something is invalid', [{ unit: 'Piece', name: 'a' }], accepted, ['unit', 'name'])).toBeNull();
  });
});

describe('rules', () => {
  it('a taught rule matches before the built-in ones; a client rule before the one for all', () => {
    const s = unitRule();
    expect(matchRule(s, 'Unit of measure is invalid')?.kind).toBe('learned');
    expect(matchRule(s, 'Barcode already exists')).toMatchObject({ kind: 'builtin', rule: { id: 'barcode-exists' } });
    const c = clientKey('client@x.com');
    const both = teach(s, { key: messageKey('Unit of measure is invalid'), sample: 'Unit of measure is invalid', field: 'unit', fix: 'clear', explain: '', scope: c, rows: 1 }, NOW);
    expect(matchRule(both, 'Unit of measure is invalid', c)).toMatchObject({ rule: { fix: 'clear' } });
    expect(matchRule(both, 'Unit of measure is invalid', 'other')).toMatchObject({ rule: { fix: 'replace' } });
    expect(matchRule(setRule(s, s.rules[0].id, { enabled: false }), 'Unit of measure is invalid')).toBeUndefined();
    expect(matchRule(setBuiltin(s, 'barcode-exists', false), 'Barcode already exists')).toBeUndefined();
  });

  it('the fix of each kind', () => {
    const s = unitRule();
    expect(fixFor(s.rules[0], 'حبه')).toEqual({ kind: 'set', value: 'Piece' });
    expect(fixFor(s.rules[0], 'Piece')).toBeUndefined();
    expect(fixFor({ fix: 'truncate', max: 5 }, 'abcdefgh')).toEqual({ kind: 'set', value: 'abcde' });
    expect(fixFor({ fix: 'truncate', max: 5 }, 'abc')).toBeUndefined();
    expect(fixFor({ fix: 'number' }, '١٢٫٥')).toEqual({ kind: 'set', value: 12.5 });
    expect(fixFor({ fix: 'number' }, '12.5')).toBeUndefined();
    expect(fixFor({ fix: 'clear', bad: [hashText(normValue('Old Supplier'))] }, 'old supplier')).toEqual({ kind: 'set', value: null });
    expect(fixFor({ fix: 'clear', bad: [] }, 'other')).toBeUndefined();
    expect(fixFor({ fix: 'clear' }, 'other', true)).toEqual({ kind: 'set', value: null });
    expect(fixFor({ fix: 'skip', bad: [hashText('x')] }, 'X')).toEqual({ kind: 'skip' });
    expect(fixFor({ fix: 'ask', max: 3 }, 'abcdef')).toEqual({ kind: 'ask', suggestion: 'abc' });
  });

  it('teaching keeps rejected values only as hashes and empties the inbox', () => {
    let s = recordUpload(EMPTY_LEARNING, { rows: 10, groups: groupRejections([{ message: 'Supplier ACME not found' }, { message: 'Weird thing' }], EMPTY_LEARNING) }, NOW);
    expect(s.inbox.map((i) => i.sample)).toEqual(['Weird thing']);
    s = teach(s, { key: messageKey('Weird thing'), sample: 'Weird thing', field: 'supplier', fix: 'clear', explain: 'x', scope: 'all', values: ['ACME Trading'], rows: 1 }, NOW);
    expect(s.inbox).toEqual([]);
    expect(JSON.stringify(s)).not.toContain('ACME Trading');
    expect(s.rules[0].bad).toEqual([hashText(normValue('ACME Trading'))]);
    // Teaching the same message again replaces the rule.
    const again = teach(s, { key: messageKey('Weird thing'), sample: 'Weird thing', field: 'supplier', fix: 'skip', explain: 'y', scope: 'all', rows: 2 }, NOW);
    expect(again.rules).toHaveLength(1);
    expect(again.rules[0]).toMatchObject({ fix: 'skip', rows: 3, uploads: 2 });
  });

  it('manage: remove, dismiss, count fixed', () => {
    const s = unitRule();
    expect(removeRule(s, s.rules[0].id).rules).toEqual([]);
    expect(countFixed(s, { [s.rules[0].id]: 3 }).rules[0].fixed).toBe(3);
    const withInbox = recordUpload(EMPTY_LEARNING, { rows: 1, groups: groupRejections([{ message: 'Odd' }], EMPTY_LEARNING) }, NOW);
    expect(dismissInbox(withInbox, messageKey('Odd')).inbox).toEqual([]);
  });
});

describe('grouping rejected rows', () => {
  it('one group per message, new first, with the status', () => {
    const s = unitRule();
    const groups = groupRejections([
      { message: 'Barcode already exists', sku: 'A' }, { message: 'Barcode already exists', sku: 'B' },
      { message: 'Product already exists (SKU: C)', sku: 'C' },
      { message: 'Unit of measure is invalid', sku: 'D' },
      { message: 'Product name must not exceed 100 characters', sku: 'E' },
      { message: 'Category Foo not found', sku: 'F' },
    ], s);
    expect(groups.map((g) => [g.status, g.items.length])).toEqual([['new', 1], ['info', 1], ['known', 2], ['known', 1], ['existing', 1]]);
  });

  it('recording counts the rules that matched and the rate', () => {
    let s = unitRule();
    const groups = groupRejections([{ message: 'Unit of measure is invalid' }, { message: 'Unit of measure is invalid' }], s);
    s = recordUpload(s, { rows: 100, groups }, NOW);
    expect(s.rules[0]).toMatchObject({ uploads: 2, rows: 6 });
    expect(rejectionRates(s)).toEqual([0.02]);
  });
});

describe('before the next upload', () => {
  it('fixes the rows with the learned rules', () => {
    const s = unitRule();
    const rows = [['a', 'حبة'], ['b', 'Piece'], ['c', 'كرتون']];
    const fixes = learnedFixes(rows, { name: [0], unit: [1] }, s);
    expect(fixes.map((f) => [f.row, f.fix])).toEqual([[0, { kind: 'set', value: 'Piece' }], [2, { kind: 'set', value: 'Box' }]]);
    expect(learnedFixes(rows, { name: [0] }, s)).toEqual([]);
  });
  it('a client rule only for that client, and it wins', () => {
    const c = clientKey('me@x.com');
    let s = unitRule(EMPTY_LEARNING, c);
    expect(learnedFixes([['a', 'حبة']], { unit: [1] }, s)).toEqual([]);
    expect(learnedFixes([['a', 'حبة']], { unit: [1] }, s, c)).toHaveLength(1);
    s = teach(s, { key: messageKey('Unit of measure is invalid'), sample: 'Unit of measure is invalid', field: 'unit', fix: 'replace', map: { 'حبة': 'Each' }, explain: '', scope: 'all', rows: 1 }, NOW);
    expect(learnedFixes([['a', 'حبة']], { unit: [1] }, s, c)[0].fix).toEqual({ kind: 'set', value: 'Piece' });
  });
});

describe('column names', () => {
  it('learned from a correction, used by the mapping', () => {
    const s = recordAlias(EMPTY_LEARNING, 'سعر البيع شامل', 'retail_price', NOW);
    const aliases = aliasesFor(s, ['الاسم', 'سعر  البيع شامل']);
    expect(aliases).toEqual({ 'سعر  البيع شامل': 'retail_price' });
    const m = mapColumns(['الاسم', 'سعر  البيع شامل'], [['x', 5]], { learned: aliases as never });
    expect(m[1]).toMatchObject({ field: 'retail_price', reasons: ['learned'] });
    expect(removeAlias(s, Object.keys(s.aliases)[0]).aliases).toEqual({});
    expect(recordAlias(s, 'سعر البيع شامل', null).aliases).toEqual({});
  });
});

describe('sharing and storage', () => {
  it('export → import on another device', () => {
    const mine = recordAlias(unitRule(), 'كود الصنف', 'sku', NOW);
    const json = exportRules(mine, NOW);
    expect(json).not.toContain('inbox');
    const theirs = importRules(EMPTY_LEARNING, json);
    expect(theirs).toMatchObject({ added: 1, updated: 0, aliases: 1 });
    expect(theirs.store.rules[0].map).toEqual(mine.rules[0].map);
    // Importing the same file again changes nothing.
    expect(importRules(theirs.store, json)).toMatchObject({ added: 0, updated: 0 });
  });
  it('rejects files that are not rules files', () => {
    expect(() => importRules(EMPTY_LEARNING, 'nope')).toThrow();
    expect(() => importRules(EMPTY_LEARNING, '{"kind":"x"}')).toThrow();
    const bad = JSON.stringify({ kind: 'rewaa-helper-rules', version: 1, rules: [{ id: 1 }], aliases: {}, builtinOff: ['not-a-rule'] });
    expect(importRules(EMPTY_LEARNING, bad)).toMatchObject({ added: 0, store: { builtinOff: [] } });
  });
  it('a broken store reads as empty', () => {
    expect(parseStore(null)).toEqual(EMPTY_LEARNING);
    expect(parseStore('{')).toEqual(EMPTY_LEARNING);
    const s = unitRule();
    expect(parseStore(JSON.stringify(s))).toEqual(s);
  });
});

describe('the Zoho note', () => {
  it('lists the re-upload and the new rules', async () => {
    const { zohoNote } = await import('../../../utils/core/upload');
    const base = { outcome: 'ok' as const, when: NOW, rejected: 0, existing: { count: 0, action: null }, problems: [], attachments: [] };
    const note = zohoNote({ ...base, learning: { firstRejected: 31, retried: 22, retryOk: 22, rules: ['وحدة القياس: حبة ← Piece'] } });
    expect(note).toContain('• المرفوض أول مرة: 31 – انصلح وأعيد رفعه 22 (نجح 22)');
    expect(note).toContain('• قاعدة جديدة: وحدة القياس: حبة ← Piece');
    expect(zohoNote(base)).not.toContain('قاعدة جديدة');
  });
});
