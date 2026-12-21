/**
 * The behavior log: how the tool behaved on each file opened in Auto Import —
 * numbers and rule names only. No client name, task number, product name,
 * price, barcode or VAT number is ever stored; an error keeps its type and
 * where it happened, never its message (a message can quote a cell).
 *
 * Kept on this device (see services/behaviorStore.ts); the user exports it as
 * a JSON file to share. Pure: no storage, no DOM.
 */
import { RULES, type RuleId } from './validate';
import { NEEDS_DECISION, GENERATED_INFO, type Decisions, type IssueGroup } from './review';

export const MAX_RUNS = 500;

export type Phase = 2 | 3 | 4 | 5;

export interface RuleStat {
  /** Distinct rows the rule found. */
  rows: number;
  accepted: number;
  rejected: number;
  /** Still waiting for a decision when the run was last saved. */
  pending: number;
  /** Applied by the tool, never decided (a generated SKU, line breaks…). */
  auto?: boolean;
}

export interface BehaviorError {
  phase: number;
  /** The function the error came from (code, not data), or "log". */
  where: string;
  /** `TypeError`, `Error`… — never the message. */
  type: string;
  /** The same error again in this run (repeats are counted, not stored). */
  count?: number;
}

export interface BehaviorRun {
  /** Random; not linked to the client or the task. */
  id: string;
  at: string;
  /** "dry": opened, checked, maybe a dry run — nothing written. "upload": a real upload ran. */
  mode: 'dry' | 'upload';
  version: string;
  sheets: number;
  rows: number;
  skippedRows: number;
  /** Seconds spent in each phase. */
  phases: Partial<Record<Phase, number>>;
  reached: Phase;
  rules: Partial<Record<RuleId, RuleStat>>;
  /** Blocking findings by rule (incl. a rejected fix that blocks). */
  blocks: Partial<Record<RuleId, number>>;
  tax?: { registered: boolean; explicitOos?: { rows: number; chosen?: 'oos' | 's' } };
  nameless?: number;
  upload?: { outcome: string; dry: boolean; rejected: number; known: number; newMessages: number };
  errors: BehaviorError[];
}

export interface BehaviorStore {
  version: 1;
  enabled: boolean;
  runs: BehaviorRun[];
}

export const EMPTY_BEHAVIOR: BehaviorStore = { version: 1, enabled: true, runs: [] };

export function parseBehavior(raw: string | null): BehaviorStore {
  if (!raw) return { ...EMPTY_BEHAVIOR, runs: [] };
  try {
    const v = JSON.parse(raw) as Partial<BehaviorStore>;
    if (v?.version !== 1 || !Array.isArray(v.runs)) return { ...EMPTY_BEHAVIOR, runs: [] };
    // A run of the wrong shape is skipped rather than breaking the page.
    const ok = (r: unknown): r is BehaviorRun => {
      const x = r as BehaviorRun;
      return !!x && typeof x === 'object' && typeof x.id === 'string' && typeof x.at === 'string'
        && !!x.rules && typeof x.rules === 'object' && !!x.blocks && typeof x.blocks === 'object' && Array.isArray(x.errors) && !!x.phases && typeof x.phases === 'object';
    };
    return { version: 1, enabled: v.enabled !== false, runs: v.runs.filter(ok).slice(-MAX_RUNS) };
  } catch {
    return { ...EMPTY_BEHAVIOR, runs: [] };
  }
}

/** Adds or replaces a run (by id); the oldest go past `MAX_RUNS`. */
/** The most the log may take in storage (characters of JSON): it shares the space with the learned rules. */
export const MAX_STORE_CHARS = 1_000_000;

export function upsertRun(store: BehaviorStore, run: BehaviorRun): BehaviorStore {
  const i = store.runs.findIndex((r) => r.id === run.id);
  let runs = (i >= 0 ? store.runs.map((r, j) => (j === i ? run : r)) : [...store.runs, run]).slice(-MAX_RUNS);
  // Over the size: the oldest runs go first.
  while (runs.length > 1 && JSON.stringify(runs).length > MAX_STORE_CHARS) runs = runs.slice(Math.ceil(runs.length / 10));
  return { ...store, runs };
}

export const MAX_ERRORS_PER_RUN = 20;

/** Adds an error to a run: a repeat is counted; at most `MAX_ERRORS_PER_RUN` different ones are kept. */
export function addError(run: BehaviorRun, e: BehaviorError): void {
  const same = run.errors.find((x) => x.phase === e.phase && x.where === e.where && x.type === e.type);
  if (same) same.count = (same.count ?? 1) + 1;
  else if (run.errors.length < MAX_ERRORS_PER_RUN) run.errors.push(e);
}

export function newRun(id: string, at: Date, version: string): BehaviorRun {
  // To the hour: the exact minute would let a run be matched to a task's note.
  const hour = new Date(at); hour.setMinutes(0, 0, 0);
  return { id, at: hour.toISOString(), mode: 'dry', version, sheets: 0, rows: 0, skippedRows: 0, phases: {}, reached: 2, rules: {}, blocks: {}, errors: [] };
}

/** One sheet's findings and decisions as rule counts (added to `into`). */
export function addRuleStats(into: Pick<BehaviorRun, 'rules' | 'blocks'>, groups: readonly IssueGroup[], d: Decisions): void {
  for (const g of groups) {
    const s: RuleStat = into.rules[g.rule] ?? { rows: 0, accepted: 0, rejected: 0, pending: 0 };
    s.rows += g.rows.length;
    if (g.severity === 'block') {
      into.blocks[g.rule] = (into.blocks[g.rule] ?? 0) + g.findings.length;
    } else if (GENERATED_INFO.has(g.rule) || (g.severity === 'auto' && !NEEDS_DECISION.has(g.rule))) {
      s.auto = true;
      s.accepted += g.rows.length;
    } else {
      let rejectedHere = 0;
      for (const r of g.rows) {
        const choice = d.rows[`${g.rule}:${r}`] ?? d.rules[g.rule];
        // Only the user's own choices count as decisions; a fix left on its default is not one.
        if (choice === 'reject') { s.rejected++; rejectedHere++; }
        else if (choice === 'accept') s.accepted++;
        else if (NEEDS_DECISION.has(g.rule)) s.pending++;
      }
      // A rejected code fix brings the problem back: it blocks.
      if (rejectedHere && NEEDS_DECISION.has(g.rule) && g.rule !== 'boolean-x') into.blocks[g.rule] = (into.blocks[g.rule] ?? 0) + rejectedHere;
    }
    into.rules[g.rule] = s;
  }
}

/** The error as stored: its type and the function it came from — never its message. */
const BUILTIN_ERRORS = new Set(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError', 'AggregateError', 'AbortError', 'TimeoutError', 'DOMException', 'QuotaExceededError', 'NotFoundError', 'NetworkError']);

export function errorShape(e: unknown, phase: number): BehaviorError {
  const err = e instanceof Error ? e : null;
  // Only real stack frames (`    at fn (file:1:2)`): a message can span lines and
  // hold "… at <word> …" from a cell, which must never be read as a place.
  const lines = err?.stack?.split('\n') ?? [];
  const first = lines.findIndex((l) => /^\s+at /.test(l));
  const frame = first < 0 ? undefined : lines.slice(first).map((l) => /^\s+at (?:async |new )?([\w$.<>]+) \(/.exec(l)?.[1]).find(Boolean);
  // A custom error name could be anything: only the built-in names are kept.
  const type = err && BUILTIN_ERRORS.has(err.name) ? err.name : 'Error';
  return { phase, where: frame ?? 'log', type };
}

// --- The page's numbers ------------------------------------------------------

/** Short names where the check's own title is a sentence. */
const SHORT: Record<string, { ar: string; en: string }> = {
  'name-placeholder': { ar: 'منتج بدون اسم', en: 'Nameless product' },
};

export const ruleLabel = (rule: string, lang: 'ar' | 'en'): string => {
  const r = SHORT[rule] ?? (RULES as Record<string, { ar: string; en: string }>)[rule];
  return r ? r[lang].split(' — ')[0].split(' (')[0] : rule;
};

export function inRange(runs: readonly BehaviorRun[], days: number | null, now: Date): BehaviorRun[] {
  if (days === null) return [...runs];
  const from = now.getTime() - days * 86_400_000;
  return runs.filter((r) => Date.parse(r.at) >= from);
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const decided = (r: BehaviorRun) => sum(Object.values(r.rules).map((s) => (s!.auto ? 0 : s!.accepted + s!.rejected)));
const rejectedOf = (r: BehaviorRun) => sum(Object.values(r.rules).map((s) => (s!.auto ? 0 : s!.rejected)));
export const blocksOf = (r: BehaviorRun) => sum(Object.values(r.blocks).map((n) => n ?? 0));
/** Decisions as the user sees them: the rules decided in a file (one rule = one decision, however many rows). */
export const decisionsOf = (r: BehaviorRun) => Object.values(r.rules).filter((s) => !s!.auto && s!.accepted + s!.rejected > 0).length;

export interface BehaviorSummary {
  runs: number;
  dry: number;
  uploads: number;
  reachedUpload: number;
  stoppedIn3: number;
  /** Rules decided per file (see `decisionsOf`). */
  avgDecisions: number;
  /** Average seconds in phase 3 (over runs that reached it). */
  avgReview: number;
  decided: number;
  rejected: number;
  errors: number;
  /** The phase with the most errors. */
  errorPhase: number | null;
}

export function summarize(runs: readonly BehaviorRun[]): BehaviorSummary {
  const in3 = runs.filter((r) => r.phases[3] !== undefined);
  const errs = runs.flatMap((r) => r.errors);
  const byPhase = new Map<number, number>();
  for (const e of errs) byPhase.set(e.phase, (byPhase.get(e.phase) ?? 0) + (e.count ?? 1));
  const errorPhase = [...byPhase].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const withDecisions = runs.filter((r) => decided(r) > 0);
  return {
    runs: runs.length,
    dry: runs.filter((r) => r.mode === 'dry').length,
    uploads: runs.filter((r) => r.mode === 'upload').length,
    reachedUpload: runs.filter((r) => r.reached === 5).length,
    stoppedIn3: runs.filter((r) => r.reached === 3).length,
    avgDecisions: withDecisions.length ? sum(withDecisions.map(decisionsOf)) / withDecisions.length : 0,
    avgReview: in3.length ? sum(in3.map((r) => r.phases[3] ?? 0)) / in3.length : 0,
    decided: sum(runs.map(decided)),
    rejected: sum(runs.map(rejectedOf)),
    errors: sum(errs.map((e) => e.count ?? 1)),
    errorPhase,
  };
}

export interface RuleRow {
  rule: string;
  files: number;
  rows: number;
  accepted: number;
  rejected: number;
  auto: boolean;
}

/** Rules by how many files they showed up in. */
export function ruleTable(runs: readonly BehaviorRun[]): RuleRow[] {
  const m = new Map<string, RuleRow>();
  for (const run of runs) {
    for (const [rule, s] of Object.entries(run.rules)) {
      if (!s) continue;
      const row = m.get(rule) ?? { rule, files: 0, rows: 0, accepted: 0, rejected: 0, auto: false };
      row.files++;
      row.rows += s.rows;
      row.accepted += s.accepted;
      row.rejected += s.rejected;
      row.auto ||= !!s.auto;
      m.set(rule, row);
    }
  }
  return [...m.values()].sort((a, b) => b.files - a.files || b.rows - a.rows);
}

export interface OosStat { files: number; rows: number; oos: number; s: number; /** The question showed and was never answered. */ pending: number }

export function oosStat(runs: readonly BehaviorRun[]): OosStat {
  const xs = runs.map((r) => r.tax?.explicitOos).filter((x): x is NonNullable<typeof x> => !!x && x.rows > 0);
  return { files: xs.length, rows: sum(xs.map((x) => x.rows)), oos: xs.filter((x) => x.chosen === 'oos').length, s: xs.filter((x) => x.chosen === 's').length, pending: xs.filter((x) => !x.chosen).length };
}

export type Alert =
  | { kind: 'overruled'; rule: string; rejected: number; decided: number }
  | { kind: 'error'; phase: number; where: string; count: number }
  | { kind: 'blocker'; rule: string; files: number }
  | { kind: 'rejected-after-checks'; uploads: number; rows: number };

/**
 * What needs a look: a fix the user mostly rejects (the suggestion may be
 * wrong), internal errors, the rule that stops the most files, and rows the
 * platform rejected although every check passed.
 */
export function alerts(runs: readonly BehaviorRun[]): Alert[] {
  const out: Alert[] = [];
  for (const r of ruleTable(runs)) {
    const d = r.accepted + r.rejected;
    if (!r.auto && d >= 5 && r.rejected / d >= 0.5) out.push({ kind: 'overruled', rule: r.rule, rejected: r.rejected, decided: d });
  }
  const errs = new Map<string, { phase: number; where: string; count: number }>();
  for (const e of runs.flatMap((r) => r.errors)) {
    const k = `${e.phase}|${e.where}`;
    const x = errs.get(k) ?? { phase: e.phase, where: e.where, count: 0 };
    x.count += e.count ?? 1;
    errs.set(k, x);
  }
  for (const x of [...errs.values()].sort((a, b) => b.count - a.count)) out.push({ kind: 'error', ...x });
  const stops = new Map<string, number>();
  for (const run of runs) for (const [rule, n] of Object.entries(run.blocks)) if (n) stops.set(rule, (stops.get(rule) ?? 0) + 1);
  const top = [...stops].sort((a, b) => b[1] - a[1])[0];
  if (top && top[1] >= 2) out.push({ kind: 'blocker', rule: top[0], files: top[1] });
  const rej = runs.filter((r) => r.upload && !r.upload.dry && r.upload.rejected > 0);
  if (rej.length) out.push({ kind: 'rejected-after-checks', uploads: rej.length, rows: sum(rej.map((r) => r.upload!.rejected)) });
  return out;
}

/** The export: the store as pretty JSON (what the user sends for analysis). */
export function exportBehavior(store: BehaviorStore): string {
  return JSON.stringify({ kind: 'rewaa-helper-behavior', exported: new Date().toISOString(), ...store }, null, 2);
}
