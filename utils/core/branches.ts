/**
 * A merchant with more than one branch (stock location).
 *
 * Rewaa's import template (as Rewaa's own MIMS import tool builds it):
 *   - `<location> Quantity` — always one column per branch (quantities always differ);
 *   - `Retail Price`, `Wholesale Price`, `Buy Price`, `Tax Code` — one column when the
 *     prices are the same in every branch, else `<location> Retail Price` … per branch;
 *   - `Cost` — always one column.
 * `<location>` is the branch's code (`DEF`, `EYE2EYE FYHA`). The import request's
 * `allSamePrice` / `allSelect` follow the same choice.
 *
 * In phase 2 every quantity column — and, when the prices differ, every retail price
 * column — belongs to one branch: guessed from the column's name, else the user picks.
 */
import { normalizeArabicHeader, type ColumnMapping, type TargetField } from './mapping';

export interface BranchSetup {
  /** Branch codes, the main branch first. */
  codes: string[];
  /** One price per product for every branch (MIMS's "Apply to all locations"). Default on. */
  samePrices: boolean;
}

/** Sheet column → branch index (0 = main). */
export type ColBranches = Readonly<Record<number, number>>;

/** Per branch: the sheet column holding its value (undefined: none). */
export interface BranchCols {
  qty: (number | undefined)[];
  /** Only when the prices differ. */
  retail_price?: (number | undefined)[];
}

/** The template columns that become per-branch when the prices differ. */
export const PER_BRANCH_PRICES = ['Retail Price', 'Wholesale Price', 'Buy Price', 'Tax Code'] as const;

export const isMultiBranch = (s: BranchSetup | null | undefined): s is BranchSetup => !!s && s.codes.length > 1;

/** The fields whose columns each belong to one branch. */
export function branchFields(s: BranchSetup | null | undefined): ReadonlySet<TargetField> {
  if (!isMultiBranch(s)) return new Set();
  return new Set<TargetField>(s.samePrices ? ['qty'] : ['qty', 'retail_price']);
}

/** Branch codes from the account's stock locations: active ones, the code (else the name), no repeats. */
export function locationCodes(locations: readonly { code?: unknown; name?: unknown; isActive?: unknown }[]): string[] {
  const out: string[] = [];
  for (const l of locations) {
    if (l.isActive === false) continue;
    const code = String(l.code ?? '').trim() || String(l.name ?? '').trim();
    if (code && !out.some((x) => x.toLowerCase() === code.toLowerCase())) out.push(code);
  }
  return out;
}

const words = (s: string) => s.split(' ').map((w) => w.replace(/^ال/, '')).filter(Boolean);

/** The branch a column's name points at (`كمية العليا` → the branch `OLAYA` named `العليا`), if exactly one. */
export function guessBranch(header: unknown, codes: readonly string[], names: readonly string[] = []): number | undefined {
  const h = ` ${words(normalizeArabicHeader(header)).join(' ')} `;
  const hits = new Set<number>();
  codes.forEach((c, i) => {
    for (const label of [c, names[i]]) {
      const w = words(normalizeArabicHeader(label ?? '')).join(' ');
      if (w && h.includes(` ${w} `)) hits.add(i);
    }
  });
  return hits.size === 1 ? [...hits][0] : undefined;
}

const QTY_WORDS = /(^| )(كميه|كميات|مخزون|رصيد|qty|quantity|stock)( |$)/;
const PRICE_WORDS = /(^| )(سعر|price)( |$)/;
const NOT_RETAIL = /شراء|تكلف|جمله|cost|buy|wholesale|online/;

/** What a column named after a branch holds: a quantity, a retail price, or neither. */
function branchColumnField(header: unknown): 'qty' | 'retail_price' | null {
  const h = words(normalizeArabicHeader(header)).join(' ');
  if (QTY_WORDS.test(h)) return 'qty';
  if (PRICE_WORDS.test(h) && !NOT_RETAIL.test(h)) return 'retail_price';
  return null;
}

/**
 * Phase 2's start for a multi-branch merchant: columns named after a branch
 * (`كمية العليا`, `سعر جدة`) get their field and branch; a branch field's other
 * columns get the branch their name points at, if any. The rest wait for the user.
 */
export function autoBranches(mapping: readonly ColumnMapping[], setup: BranchSetup, names: readonly string[] = []): { mapping: ColumnMapping[]; colBranch: Record<number, number> } {
  const fields = branchFields(setup);
  const colBranch: Record<number, number> = {};
  // A field that is no longer per branch (prices back to "same") keeps one column: the surest.
  const keep = new Map<string, ColumnMapping>();
  for (const m of mapping) if (m.field && !fields.has(m.field) && (!keep.has(m.field) || m.confidence > keep.get(m.field)!.confidence)) keep.set(m.field, m);
  const single = mapping.map((m) => (m.field && !fields.has(m.field) && keep.get(m.field) !== m ? { ...m, field: null, confidence: 0, reasons: ['header-close' as const] } : m));
  if (!fields.size) return { mapping: single, colBranch };
  const out = single.map((m) => {
    const b = guessBranch(m.header, setup.codes, names);
    if (m.field && fields.has(m.field)) {
      if (b !== undefined) colBranch[m.index] = b;
      return m;
    }
    if (m.field || b === undefined) return m;
    const f = branchColumnField(m.header);
    if (!f || !fields.has(f)) return m;
    colBranch[m.index] = b;
    return { ...m, field: f, confidence: 0.9, reasons: ['header-close' as const] };
  });
  return { mapping: out, colBranch };
}

/** Columns of a branch field with no branch yet: phase 2 cannot go on. */
export function unassigned(fields: Readonly<Record<string, readonly number[] | undefined>>, colBranch: ColBranches, setup: BranchSetup | null | undefined): number[] {
  const out: number[] = [];
  for (const f of branchFields(setup)) for (const c of fields[f] ?? []) if (colBranch[c] === undefined) out.push(c);
  return out.sort((a, b) => a - b);
}

/** Two columns on the same branch and field: the second is ambiguous. */
export function doubled(fields: Readonly<Record<string, readonly number[] | undefined>>, colBranch: ColBranches, setup: BranchSetup | null | undefined): number[] {
  const out: number[] = [];
  for (const f of branchFields(setup)) {
    const seen = new Set<number>();
    for (const c of fields[f] ?? []) {
      const b = colBranch[c];
      if (b === undefined) continue;
      if (seen.has(b)) out.push(c);
      seen.add(b);
    }
  }
  return out;
}

/** The output's per-branch columns; undefined for a single branch (the files work as before). */
export function branchCols(fields: Readonly<Record<string, readonly number[] | undefined>>, colBranch: ColBranches, setup: BranchSetup | null | undefined): BranchCols | undefined {
  if (!isMultiBranch(setup)) return undefined;
  const pick = (f: string) => setup.codes.map((_, b) => (fields[f] ?? []).find((c) => colBranch[c] === b));
  return { qty: pick('qty'), ...(setup.samePrices ? {} : { retail_price: pick('retail_price') }) };
}
