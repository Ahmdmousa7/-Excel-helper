/**
 * The tax decision — required before upload.
 *
 *   - A VAT number on the Zoho task (or on the platform account) → the
 *     merchant is registered: products are `S`.
 *   - No VAT number anywhere → we do NOT assume "not subject to tax"; the
 *     number is often just not written down. The user picks:
 *       · "has VAT" and types the number → `S`;
 *       · "not subject to tax" (only if the client confirmed) → `VATEX-SA-OOS`;
 *       · "ask the customer" → a Zoho note + FLAG, and upload waits.
 *   - A registered merchant: products the client marked "no" are `S` too.
 *     Products the client marked "out of scope" (VATEX-SA-OOS) by name are
 *     asked about — kept OOS or made `S` — with no default; upload waits.
 */
import { toAsciiDigits } from './numbers';
import { normalizeBoolean } from './validate';

export const TAX_S = 'S';
export const TAX_OOS = 'VATEX-SA-OOS';

/** A Saudi VAT number: 15 digits, starting and ending with 3. */
export function isValidVatNumber(v: unknown): boolean {
  return /^3\d{13}3$/.test(normalizeVat(v));
}

export function normalizeVat(v: unknown): string {
  return toAsciiDigits(String(v ?? '')).replace(/[\s-]/g, '');
}

export type TaxMark = 'S' | 'OOS' | 'yes' | 'no' | 'empty' | 'invalid';

/** What a client wrote in a tax column (`S`, `نعم`, `15%`, `لا`, …). */
export function readTaxMark(v: unknown): TaxMark {
  const s = toAsciiDigits(String(v ?? '')).trim();
  if (s === '') return 'empty';
  const up = s.toUpperCase();
  if (up === 'S') return 'S';
  if (up === TAX_OOS || up === 'OOS' || /^خارج (ال)?نطاق( (ال)?ضريب[ةهي])?$/.test(s.replace(/\s+/g, ' '))) return 'OOS';
  if (/^(15|15%|0?\.15|15\.0+%?)$/.test(s)) return 'yes';
  if (/^(0+(\.0+)?%?)$/.test(s)) return 'no';
  const b = normalizeBoolean(s);
  if (b === 'yes' || b === 'no') return b;
  if (['خاضع', 'خاضعه', 'مع ضريبه', 'مع ضريبة'].includes(s)) return 'yes';
  if (['غير خاضع', 'غير خاضعه', 'معفي', 'معفى', 'بدون ضريبه', 'بدون ضريبة'].includes(s)) return 'no';
  return 'invalid';
}

export interface TaxColumnSummary {
  hasColumn: boolean;
  counts: Record<TaxMark, number>;
}

type Rows = readonly (readonly unknown[])[];

/** One mark per row: the first non-empty tax column wins. */
/** The user's phase-3 edits: typed cells (`"row:col"`) and deleted rows (read as empty). */
export interface TaxEdits { cells: Readonly<Record<string, string>>; deleted: readonly number[] }

export function taxMarks(rows: Rows, cols: readonly number[], edits?: TaxEdits): TaxMark[] {
  const deleted = new Set(edits?.deleted ?? []);
  return rows.map((row, r) => {
    if (deleted.has(r)) return 'empty';
    for (const c of cols) {
      const typed = edits?.cells[`${r}:${c}`];
      const m = readTaxMark(typed ?? row[c]);
      if (m !== 'empty') return m;
    }
    return 'empty';
  });
}

export function summarizeTaxColumn(rows: Rows, cols: readonly number[], edits?: TaxEdits): TaxColumnSummary {
  const counts: Record<TaxMark, number> = { S: 0, OOS: 0, yes: 0, no: 0, empty: 0, invalid: 0 };
  const gone = new Set(edits?.deleted ?? []);
  taxMarks(rows, cols, edits).forEach((m, r) => { if (!gone.has(r)) counts[m]++; });
  return { hasColumn: cols.length > 0, counts };
}

export interface VatSources {
  /** From the Zoho task (phase 5, extension). */
  task?: string;
  /** From the platform account (phase 5, extension). */
  platform?: string;
}

/** The first valid VAT number found, task first. */
export function knownVat(s: VatSources): string | undefined {
  for (const v of [s.task, s.platform]) if (isValidVatNumber(v)) return normalizeVat(v);
  return undefined;
}

export type TaxDecision = { kind: 'vat'; number: string } | { kind: 'oos' } | { kind: 'ask' };

export interface TaxPlan {
  ready: boolean;
  /** Why upload is blocked. */
  blocked?: 'no-decision' | 'invalid-vat' | 'waiting-customer' | 'oos-choice';
  /** Registered merchant: rows the client marked OOS by name, and what they got. */
  explicitOos?: { count: number; as: 'oos' | 's' };
  /** The merchant's VAT number, when registered. */
  vat?: string;
  /** Where the VAT number came from. */
  from?: 'task' | 'platform' | 'user';
  /** One code per row, when ready. */
  codes?: string[];
  /** A Zoho note to add, and whether to FLAG the task. */
  zohoNote?: string;
  flag: boolean;
}

export const ZOHO_NOTE = {
  ar: 'الرجاء تأكيد الرقم الضريبي للتاجر — غير موجود في التاسك ولا في المنصة. الرفع متوقف لحين الرد.',
  en: "Please confirm the merchant's VAT number — it is not on the task or the platform. Upload is on hold until we hear back.",
};

export interface TaxInput {
  sources: VatSources;
  decision?: TaxDecision;
  marks: readonly TaxMark[];
  /** Registered merchant: what the rows marked OOS by name get (the user's choice, no default). */
  explicitOos?: 'oos' | 's';
  lang?: 'ar' | 'en';
}

export function planTax(input: TaxInput): TaxPlan {
  const lang = input.lang ?? 'ar';
  const found = knownVat(input.sources);
  const decision: TaxDecision | undefined = found ? { kind: 'vat', number: found } : input.decision;
  const from: TaxPlan['from'] = found ? (isValidVatNumber(input.sources.task) ? 'task' : 'platform') : 'user';

  if (!decision) return { ready: false, blocked: 'no-decision', flag: false };
  if (decision.kind === 'ask') return { ready: false, blocked: 'waiting-customer', zohoNote: ZOHO_NOTE[lang], flag: true };
  if (decision.kind === 'oos') return { ready: true, codes: input.marks.map(() => TAX_OOS), flag: false };
  if (!isValidVatNumber(decision.number)) return { ready: false, blocked: 'invalid-vat', flag: false };

  // A registered merchant: every product is S, even one the client marked "no"
  // (the user's rule). Rows marked OOS by name wait for the user's choice.
  const count = input.marks.filter((m) => m === 'OOS').length;
  const vat = normalizeVat(decision.number);
  if (count && !input.explicitOos) return { ready: false, blocked: 'oos-choice', vat, from, explicitOos: undefined, flag: false };
  const codes = input.marks.map((m) => (m === 'OOS' && input.explicitOos === 'oos' ? TAX_OOS : TAX_S));
  return { ready: true, vat, from, codes, flag: false, ...(count ? { explicitOos: { count, as: input.explicitOos! } } : {}) };
}
