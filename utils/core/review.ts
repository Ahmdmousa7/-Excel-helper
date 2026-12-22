/**
 * Phase 3 — check, fix, and let the user decide.
 *
 *   1. `runChecks` applies the user's cell edits and deleted rows to the sheet
 *      and runs the tested rules (`validateRows`) on it, with the phase 2
 *      mapping and grouping (hyphens are replaced in variable products only).
 *   2. `groupFindings` turns the findings into one group per rule, worst
 *      first: block (the user must fix) → confirm (a default fix the user can
 *      reject) → auto (a safe fix the user can undo).
 *   3. `finalRows` builds the rows that go on to the output files: each fix
 *      kept or undone as the user decided, deleted rows left out.
 *
 * Edits are applied BEFORE the checks, so a fixed cell is checked like any
 * other; decisions are applied AFTER, so undoing one fix never re-runs the rest.
 */
import { identifierText } from './numbers';
import { identifierKey } from '../identifiers';
import { removeLineBreaks, variableSafeName } from './text';
import { FIELDS, RULES, isNamelessName, repairIdentifier, validateRows, variableSafeSku, type Finding, type RuleId, type Severity, type ValidationResult } from './validate';

type Rows = readonly (readonly unknown[])[];
type FieldIndex = Readonly<Record<string, readonly number[] | undefined>>;

// --- Mapping bridge --------------------------------------------------------------

const VALIDATED = new Set<string>(FIELDS.map((f) => f.key));

/**
 * The phase 2 mapping (`pack1_sku`, …) in the shape `validateRows` reads
 * (`pack_1_sku`). Tax is left out: the tax decision (`tax.ts`) sets it.
 */
export function toValidationMapping(fields: FieldIndex): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const [key, cols] of Object.entries(fields)) {
    if (!cols?.length || key === 'tax') continue;
    const m = key.match(/^pack([1-3])_(label|size|sku|barcode)$/);
    const target = m ? `pack_${m[1]}_${m[2]}` : key;
    if (VALIDATED.has(target)) out[target] = [...cols];
  }
  return out;
}

// --- Edits and checks --------------------------------------------------------------

export interface ReviewEdits {
  /** `"row:col"` → the value the user typed. */
  cells: Readonly<Record<string, string>>;
  /** Row indices the user deleted. */
  deleted: readonly number[];
}

export const NO_EDITS: ReviewEdits = { cells: {}, deleted: [] };

export const cellKey = (r: number, c: number) => `${r}:${c}`;

/** A copy of `rows` with the typed values in place. */
export function applyEdits(rows: Rows, edits: ReviewEdits): unknown[][] {
  const out = rows.map((row) => [...row]);
  for (const [key, value] of Object.entries(edits.cells)) {
    const [r, c] = key.split(':').map(Number);
    if (out[r]) out[r][c] = value;
  }
  return out;
}

export interface CheckInput {
  rows: Rows;
  headers: readonly string[];
  /** The phase 2 mapping, `{ field: [column] }`. */
  fields: FieldIndex;
  /** Rows that belong to variable products. */
  variableRows?: ReadonlySet<number>;
  costIncVat?: boolean;
  retailIncVat?: boolean;
  /** SKUs of the file's other sheets (a composite's raw materials), for the ingredient check. */
  knownSkus?: readonly unknown[];
}

export interface CheckRun {
  /** The rows the checks ran on: the sheet with the user's edits. */
  input: unknown[][];
  result: ValidationResult;
}

export async function runChecks(check: CheckInput, edits: ReviewEdits = NO_EDITS): Promise<CheckRun> {
  const input = applyEdits(check.rows, edits);
  const result = await validateRows(input, check.headers, toValidationMapping(check.fields), {
    costIncVat: check.costIncVat ?? false,
    retailIncVat: check.retailIncVat ?? true,
    variableRows: check.variableRows,
    skipRows: new Set(edits.deleted),
    repairs: true,
  });
  nearIngredients(result, check, new Set(edits.deleted));
  return { input, result };
}

/** A code with its symbols and spaces removed: `RM-.12` and `RM-12` meet. */
const looseCode = (v: string) => v.toUpperCase().replace(/[^A-Z0-9\u0600-\u06FF]/g, '');

/**
 * An ingredient SKU that no product in the file has, but that is one product's
 * SKU with an extra symbol (`RM-.12` → `RM-12`): the product's SKU is proposed,
 * for the user's decision. Other unknown codes stay as they are (phase 4 lists them:
 * the material may already be in the account).
 */
function nearIngredients(result: ValidationResult, check: CheckInput, deleted: ReadonlySet<number>): void {
  const cols = Object.entries(check.fields).filter(([k]) => /^ingredient\d+_sku$/.test(k)).flatMap(([, c]) => c ?? []);
  if (!cols.length) return;
  const known = new Set<string>();
  const loose = new Map<string, Set<string>>();
  const add = (v: unknown) => {
    const s = cellText(v).trim();
    if (!s) return;
    known.add(identifierKey(s));
    const l = looseCode(s);
    if (!l) return;
    if (!loose.has(l)) loose.set(l, new Set());
    loose.get(l)!.add(s);
  };
  for (const v of check.knownSkus ?? []) add(v);
  for (const c of check.fields.sku ?? []) result.rows.forEach((row, r) => { if (!deleted.has(r)) add(row[c]); });
  result.rows.forEach((row, r) => {
    if (deleted.has(r)) return;
    for (const c of cols) {
      const v = cellText(row[c]).trim();
      if (!v || known.has(identifierKey(v))) continue;
      const near = loose.get(looseCode(v));
      if (near?.size !== 1) continue;
      const [sku] = near;
      row[c] = sku;
      result.actions[r]?.push(`Ingredient Code Matched (${sku})`);
      result.findings.push({ rowIndex: r, colIndex: c, rule: 'ingredient-near-match' });
    }
  });
}

// --- Groups --------------------------------------------------------------------------

export interface IssueGroup {
  rule: RuleId;
  severity: Severity;
  findings: Finding[];
  /** Distinct rows, in file order. */
  rows: number[];
  /** The rule rewrites values (a fix), rather than only reporting them. */
  changes: boolean;
}

const SEVERITY_ORDER: Record<Severity, number> = { block: 0, confirm: 1, auto: 2 };

export const cellText = (v: unknown): string => (v === undefined || v === null ? '' : String(v));

export function groupFindings(run: CheckRun): IssueGroup[] {
  const byRule = new Map<RuleId, Finding[]>();
  for (const f of run.result.findings) {
    if (!byRule.has(f.rule)) byRule.set(f.rule, []);
    byRule.get(f.rule)!.push(f);
  }
  const groups: IssueGroup[] = [];
  for (const [rule, findings] of byRule) {
    groups.push({
      rule,
      severity: RULES[rule].severity,
      findings,
      rows: [...new Set(findings.map((f) => f.rowIndex))].sort((a, b) => a - b),
      changes: findings.some((f) => cellText(before(run, f)) !== cellText(after(run, f))),
    });
  }
  return groups.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.findings.length - a.findings.length);
}

/** The cell as the client wrote it (with the user's edits). */
export const before = (run: CheckRun, f: Finding): unknown => run.input[f.rowIndex]?.[f.colIndex];
/** The cell after every fix. */
export const after = (run: CheckRun, f: Finding): unknown => run.result.rows[f.rowIndex]?.[f.colIndex];

// --- Decisions ---------------------------------------------------------------------

export type Decision = 'accept' | 'reject';

export interface Decisions {
  /** Per rule; a missing rule is accepted. */
  rules: Partial<Record<RuleId, Decision>>;
  /** Per row, overriding the rule: `"rule:row"`. */
  rows: Readonly<Record<string, Decision>>;
}

export const NO_DECISIONS: Decisions = { rules: {}, rows: {} };

/**
 * Fixes that change a code or invent a value: nothing is accepted for the user —
 * each needs an explicit accept or reject (per rule or per row) before the file
 * is ready. `boolean-x` is answered by choosing yes/no for the column (an edit).
 * A generated SKU is not here: it is information only (the user's rule) — see `GENERATED_INFO`.
 */
export const NEEDS_DECISION: ReadonlySet<RuleId> = new Set<RuleId>([
  'name-placeholder', 'id-repaired', 'id-repaired-trimmed', 'barcode-cleared', 'pack-sku-missing', 'sku-variable-chars', 'category-promoted', 'price-from', 'ingredient-near-match',
  'sku-duplicate', 'barcode-duplicate', 'barcode-equals-sku', 'boolean-x',
]);

/** SKUs the tool generated: always applied, shown for information, never decided. */
export const GENERATED_INFO: ReadonlySet<RuleId> = new Set<RuleId>(['sku-missing']);

/** Two products would share one code if the fix is undone. */
export const DUP_RULES: ReadonlySet<RuleId> = new Set<RuleId>(['sku-duplicate', 'barcode-duplicate', 'barcode-equals-sku']);

/**
 * After a mapping change that keeps the rows, cell edits stay but decisions on
 * code fixes go: a new column can bring new findings of the same rule (or on the
 * same row), and those were never shown to the user.
 */
export function withoutCodeDecisions(d: Decisions): Decisions {
  const rules = Object.fromEntries(Object.entries(d.rules).filter(([r]) => !NEEDS_DECISION.has(r as RuleId))) as Decisions['rules'];
  const rows = Object.fromEntries(Object.entries(d.rows).filter(([k]) => !NEEDS_DECISION.has(k.slice(0, k.lastIndexOf(':')) as RuleId)));
  return { rules, rows };
}

/** A finding still waiting for the user's decision (see `NEEDS_DECISION`). */
export function isPending(d: Decisions, rule: RuleId, row: number): boolean {
  if (rule === 'boolean-x') return true;
  return NEEDS_DECISION.has(rule) && (d.rows[`${rule}:${row}`] ?? d.rules[rule]) === undefined;
}

/** What applies to one finding. Blocking findings change nothing, so they are never "rejected". */
export function decisionFor(d: Decisions, rule: RuleId, row: number): Decision {
  if (RULES[rule].severity === 'block' || GENERATED_INFO.has(rule)) return 'accept';
  return d.rows[`${rule}:${row}`] ?? d.rules[rule] ?? 'accept';
}

/**
 * The value of a cell when only some of its fixes are kept — the only cells
 * with more than one fix are names (line break + hyphen) and identifiers
 * (digits normalised + generated/suffixed).
 */
function partialValue(original: unknown, fixed: unknown, kept: ReadonlySet<RuleId>): unknown {
  if (kept.has('name-placeholder')) return fixed;
  if (kept.has('barcode-cleared')) return '';
  if (kept.has('name-line-break') || kept.has('name-hyphen-variable')) {
    let v = cellText(original);
    if (kept.has('name-line-break')) v = removeLineBreaks(v);
    if (kept.has('name-hyphen-variable')) v = variableSafeName(v);
    return v;
  }
  if (kept.has('id-repaired') || kept.has('id-repaired-trimmed') || kept.has('sku-variable-chars')) {
    const text = identifierText(original);
    const v = kept.has('id-repaired') || kept.has('id-repaired-trimmed') ? repairIdentifier(text) ?? text : text;
    return kept.has('sku-variable-chars') ? variableSafeSku(v) : v;
  }
  if (kept.has('id-normalized')) return identifierText(original);
  return original;
}

export interface FinalRows {
  rows: unknown[][];
  /** For each output row, its index in the sheet. */
  source: number[];
}

/** The rows for the output files: fixes kept or undone, deleted rows out, no error column. */
export function finalRows(run: CheckRun, width: number, decisions: Decisions, edits: ReviewEdits = NO_EDITS): FinalRows {
  const byCell = new Map<string, Finding[]>();
  for (const f of run.result.findings) {
    if (cellText(before(run, f)) === cellText(after(run, f))) continue;
    const k = cellKey(f.rowIndex, f.colIndex);
    if (!byCell.has(k)) byCell.set(k, []);
    byCell.get(k)!.push(f);
  }
  const rows = run.result.rows.map((row) => row.slice(0, width));
  for (const [k, findings] of byCell) {
    const kept = new Set(findings.filter((f) => decisionFor(decisions, f.rule, f.rowIndex) === 'accept').map((f) => f.rule));
    if (kept.size === findings.length) continue;
    const [r, c] = k.split(':').map(Number);
    rows[r][c] = kept.size === 0 ? run.input[r][c] : partialValue(run.input[r][c], run.result.rows[r][c], kept);
  }
  const deleted = new Set(edits.deleted);
  const out: FinalRows = { rows: [], source: [] };
  rows.forEach((row, i) => {
    if (deleted.has(i)) return;
    out.rows.push(row);
    out.source.push(i);
  });
  return out;
}

// --- Summary -----------------------------------------------------------------------

export interface Readiness {
  rows: number;
  block: number;
  confirm: number;
  auto: number;
  /** Findings waiting for an explicit decision (see `NEEDS_DECISION`). */
  pending: number;
  /** No blocking finding and no pending decision left. */
  ready: boolean;
}

/**
 * Fixes that replaced a blocking problem: undoing one brings the problem back
 * (an empty name, a code with invalid characters, two products with one SKU or
 * barcode, a barcode that is another product's SKU — the platform rejects them;
 * a product or pack without a SKU), so a rejected one blocks.
 */
// A rejected ingredient match keeps the code as written: the material may already be in the account (phase 4 lists it).
export const BLOCKS_WHEN_REJECTED: ReadonlySet<RuleId> = new Set<RuleId>([...NEEDS_DECISION].filter((r) => r !== 'boolean-x' && r !== 'ingredient-near-match'));

/** Findings whose fix was rejected and which therefore block (see `BLOCKS_WHEN_REJECTED`). */
export function rejectedBlocking(groups: readonly IssueGroup[], decisions: Decisions): number {
  return groups.filter((g) => BLOCKS_WHEN_REJECTED.has(g.rule))
    .reduce((sum, g) => sum + g.rows.filter((r) => decisionFor(decisions, g.rule, r) === 'reject').length, 0);
}

export function readiness(groups: readonly IssueGroup[], rowCount: number, edits: ReviewEdits = NO_EDITS, decisions: Decisions = NO_DECISIONS): Readiness {
  const n = (s: Severity) => groups.filter((g) => g.severity === s).reduce((sum, g) => sum + g.findings.length, 0);
  const block = n('block') + rejectedBlocking(groups, decisions);
  // One decision per rule and row (a fix can touch several cells of the row).
  const pending = groups.reduce((sum, g) => sum + g.rows.filter((r) => isPending(decisions, g.rule, r)).length, 0);
  return { rows: rowCount - edits.deleted.length, block, confirm: n('confirm'), auto: n('auto'), pending, ready: block === 0 && pending === 0 };
}

/** The issues report: one line per finding, worst first. `excelRow` maps a row index to its row in the file. */
export function issueReport(run: CheckRun, groups: readonly IssueGroup[], headers: readonly string[], decisions: Decisions, lang: 'ar' | 'en', excelRow: (r: number) => number): unknown[][] {
  const head = lang === 'ar'
    ? ['الصف', 'المشكلة', 'النوع', 'العمود', 'قبل', 'بعد', 'القرار']
    : ['Row', 'Issue', 'Severity', 'Column', 'Before', 'After', 'Decision'];
  const sev: Record<Severity, { ar: string; en: string }> = {
    block: { ar: 'لازم تصلحها', en: 'Must fix' },
    confirm: { ar: 'تحتاج موافقة', en: 'Confirm' },
    auto: { ar: 'تلقائي', en: 'Automatic' },
  };
  const dec: Record<Decision, { ar: string; en: string }> = { accept: { ar: 'مقبول', en: 'Accepted' }, reject: { ar: 'مرفوض', en: 'Rejected' } };
  const auto = { ar: 'تلقائي', en: 'Automatic' };
  const waiting = { ar: '⏳ بانتظار القرار', en: '⏳ Waiting for a decision' };
  // Only what the user accepted reads "Accepted": automatic fixes say so, undecided ones wait.
  const decided = (g: IssueGroup, f: Finding) => (g.severity === 'block' ? ''
    : isPending(decisions, g.rule, f.rowIndex) ? waiting[lang]
    : g.severity === 'auto' && decisionFor(decisions, g.rule, f.rowIndex) === 'accept' ? auto[lang]
    : dec[decisionFor(decisions, g.rule, f.rowIndex)][lang]);
  const out: unknown[][] = [head];
  for (const g of groups) {
    for (const f of g.findings) {
      out.push([
        excelRow(f.rowIndex), RULES[g.rule][lang], sev[g.severity][lang], headers[f.colIndex] ?? '',
        cellText(before(run, f)), g.severity === 'block' ? '' : cellText(after(run, f)),
        decided(g, f),
      ]);
    }
  }
  return out;
}

// --- Hand-off to the output files ----------------------------------------------------

/** The final rows by sheet row: `null` where the user deleted the row. */
export function bySheetRow(final: FinalRows, rowCount: number): (unknown[] | null)[] {
  const out: (unknown[] | null)[] = Array.from({ length: rowCount }, () => null);
  final.source.forEach((r, i) => { out[r] = final.rows[i]; });
  return out;
}

// Codes the tool made: generated, or suffixed to break a duplicate (`X-1`).
const GENERATED: ReadonlySet<RuleId> = new Set<RuleId>(['sku-missing', 'pack-sku-missing', 'sku-duplicate']);

/**
 * What the tool did to each cell, for the output preview: `gen` for a
 * generated SKU, `fix` for a kept fix or the user's own edit.
 */
export function cellMarks(run: CheckRun, decisions: Decisions, edits: ReviewEdits = NO_EDITS): Map<string, 'fix' | 'gen'> {
  const marks = new Map<string, 'fix' | 'gen'>();
  for (const key of Object.keys(edits.cells)) marks.set(key, 'fix');
  for (const f of run.result.findings) {
    if (cellText(before(run, f)) === cellText(after(run, f))) continue;
    if (decisionFor(decisions, f.rule, f.rowIndex) !== 'accept') continue;
    const k = cellKey(f.rowIndex, f.colIndex);
    if (GENERATED.has(f.rule)) marks.set(k, 'gen');
    else if (!marks.has(k)) marks.set(k, 'fix');
  }
  return marks;
}

// --- Output sheet facts -------------------------------------------------------------

export interface OutputSheet {
  headers: string[];
  fields: Record<string, number[]>;
  rows: (unknown[] | null)[];
}

/** Products named by the tool ("منتج بدون اسم – SKU") in the rows for the output files. */
export function countNameless(sheet: OutputSheet): number {
  const col = sheet.fields.name?.[0];
  if (col === undefined) return 0;
  return sheet.rows.filter((row) => row && isNamelessName(row[col])).length;
}
