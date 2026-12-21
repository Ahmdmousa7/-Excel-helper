import { describe, expect, it } from 'vitest';
import { findBackdoorLink, linkInfo, parseCsv, parseImportResult } from '../../../utils/core/backdoor';

// Synthetic, unsigned tokens only.
const b64url = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (p: object) => `${b64url({ alg: 'none' })}.${b64url(p)}.sig`;
const NOW = Date.parse('2026-12-16T10:00:00Z');
const link = (p: object) => `https://platform.rewaatech.com/magic-link-login?code=${jwt(p)}`;
const exp = (min: number) => Math.floor((NOW + min * 60_000) / 1000);

describe('linkInfo', () => {
  it('reads email and times from the JWT payload', () => {
    const i = linkInfo(link({ email: 'owner@demo.test', exp: exp(120), iat: exp(0) }));
    expect(i).toEqual({ email: 'owner@demo.test', exp: exp(120) * 1000, iat: exp(0) * 1000 });
  });
  it('not a magic link → null', () => {
    expect(linkInfo('https://platform.rewaatech.com/inventory')).toBeNull();
    expect(linkInfo('nonsense')).toBeNull();
  });
});

describe('findBackdoorLink', () => {
  const note = (content: string, min = 0, id = 'n') => ({ id, Note_Content: content, Created_Time: new Date(NOW - min * 60_000).toISOString() });

  it('newest valid link for the task email', () => {
    const r = findBackdoorLink([
      note(link({ email: 'owner@demo.test', exp: exp(300) }), 50, 'old'),
      note(`رابط: ${link({ email: 'owner@demo.test', exp: exp(200) }).replace(/&/g, '&amp;')}`, 5, 'new'),
    ], 'Owner@Demo.test', NOW);
    expect(r.found?.noteId).toBe('new');
  });

  it('another account → not used', () => {
    const r = findBackdoorLink([note(link({ email: 'someone@else.test', exp: exp(300) }))], 'owner@demo.test', NOW);
    expect(r).toEqual({ problem: 'other-email' });
  });

  it('less than 30 min left → expired', () => {
    expect(findBackdoorLink([note(link({ email: 'owner@demo.test', exp: exp(20) }))], 'owner@demo.test', NOW).problem).toBe('expired');
  });

  it('no expiry: valid for 60 min after the note', () => {
    expect(findBackdoorLink([note(link({ email: 'owner@demo.test' }), 30)], 'owner@demo.test', NOW).found).toBeTruthy();
    expect(findBackdoorLink([note(link({ email: 'owner@demo.test' }), 90)], 'owner@demo.test', NOW).problem).toBe('expired');
  });

  it('capitals in the link email cannot log in', () => {
    expect(findBackdoorLink([note(link({ email: 'Owner@demo.test', exp: exp(300) }))], 'owner@demo.test', NOW).problem).toBe('capital-email');
  });

  it('admin links are ignored', () => {
    const admin = `https://admin.platform.rewaatech.com/magic-link-login?code=${jwt({ email: 'owner@demo.test', exp: exp(300) })}`;
    expect(findBackdoorLink([note(admin)], 'owner@demo.test', NOW)).toEqual({ problem: 'none' });
  });
});

describe('import result', () => {
  it('parses quoted CSV with a BOM', () => {
    expect(parseCsv('﻿a,"b,c","d ""q"""\r\n1,2,3\n')).toEqual([['a', 'b,c', 'd "q"'], ['1', '2', '3']]);
  });

  it('rejected rows: first error, sku, name, row number', () => {
    const csv = [
      'Product Name,SKU,errors,rowId',
      'شاي,T-1,,abc-2',
      'عصير,J-1,Category not found | other,abc-3',
      'مناديل,,Product already exists (SKU: N-9),abc-4',
    ].join('\n');
    const r = parseImportResult(csv);
    expect(r.rows).toBe(3);
    expect(r.rejected).toEqual([
      { message: 'Category not found', sku: 'J-1', name: 'عصير', row: 3 },
      { message: 'Product already exists (SKU: N-9)', sku: 'N-9', name: 'مناديل', row: 4 },
    ]);
  });

  it('empty → nothing', () => {
    expect(parseImportResult('')).toEqual({ rows: 0, rejected: [] });
  });
});
