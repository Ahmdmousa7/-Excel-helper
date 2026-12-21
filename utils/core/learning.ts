/**
 * Phase 7 — the tool learns from what the platform rejects.
 *
 *   1. After an upload, `groupRejections` puts the rejected rows under their
 *      platform message (one group per message, numbers and quoted values
 *      ignored), each marked: known (a learned or built-in rule fixes it),
 *      existing (the product is already there), or new.
 *   2. For a new message the user teaches the tool once (`teach`): which
 *      column, and what to do — replace values, clear the cell, shorten the
 *      text, clean the number, skip the row, or ask every time.
 *   3. `fixFor` gives the fix of one value under a rule; the re-upload and
 *      phase 3 (`learnedFixes`, before the next upload) both use it.
 *   4. Column names the user corrected in phase 2 are learned too (`aliases`).
 *
 * What is kept: the platform's message, the fix, the column, counts. Client
 * values that only identify a bad row (for "clear"/"skip"/"ask") are kept as
 * hashes, never as text; a client a rule is limited to is kept as a hash too.
 * The replacement map of a "replace" rule is kept as typed (unit words).
 */
import { parseLocaleNumber } from './numbers';
import { builtinRule, BUILTIN_RULES, type BuiltinRule } from './upload';

export type FixType = 'replace' | 'clear' | 'truncate' | 'number' | 'skip' | 'ask';

export interface LearnedRule {
  id: string;
  /** `messageKey` of the platform's message. */
  key: string;
  /** One message as the platform wrote it. */
  sample: string;
  /** The column (phase 2 field) the message is about; null: the whole row. */
  field: string | null;
  fix: FixType;
  /** replace: normalised value → the new value. */
  map?: Record<string, string>;
  /** truncate: the longest allowed text (also the "too long" condition of skip/ask). */
  max?: number;
  /** clear/skip/ask: hashes of the values the platform rejected. */
  bad?: string[];
  /** The explanation for the client report and the Zoho note. */
  explain: string;
  /** 'all', or a client's hash (`clientKey`). */
  scope: string;
  enabled: boolean;
  uploads: number;
  rows: number;
  /** Rows the rule fixed before an upload or for a re-upload. */
  fixed: number;
  created: string;
  last: string;
}

export interface InboxItem {
  key: string;
  sample: string;
  rows: number;
  uploads: number;
  last: string;
}

export interface UploadStat {
  when: string;
  rows: number;
  rejected: number;
}

export interface Alias {
  field: string;
  /** The header as the user saw it (for the list). */
  header: string;
  count: number;
  last: string;
}

export interface LearningStore {
  version: 1;
  rules: LearnedRule[];
  /** Built-in rules the user turned off. */
  builtinOff: string[];
  /** normalised header → field. */
  aliases: Record<string, Alias>;
  /** Messages seen without a rule. */
  inbox: InboxItem[];
  stats: UploadStat[];
}

export const EMPTY_LEARNING: LearningStore = { version: 1, rules: [], builtinOff: [], aliases: {}, inbox: [], stats: [] };

const MAX_STATS = 60;
const MAX_INBOX = 100;
const MAX_BAD = 500;

// --- Keys and hashes -------------------------------------------------------------

/** A message without the parts that change from row to row (SKUs, numbers, quoted values). */
export function messageKey(message: string): string {
  return message
    .toLowerCase()
    .replace(/\(([^)]*)\)/g, (_, inner: string) => (/:/.test(inner) ? `(${inner.split(':')[0].trim()}: …)` : '(…)'))
    .replace(/(["'“”‘’«»]).*?\1/g, '…')
    .replace(/:\s*[^\s,;]+$/g, ': …')
    .replace(/[a-z0-9_-]*\d[a-z0-9_.-]*/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A short stable hash (cyrb53) — values and clients are kept only like this. */
export function hashText(s: string): string {
  let h1 = 0xdeadbeef ^ 0;
  let h2 = 0x41c6ce57 ^ 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The value as rules compare it: trimmed, one space, lower case, Arabic letter forms joined. */
export function normValue(v: unknown): string {
  return String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

/** The hash a client is known by (their account e-mail or the merchant). */
export const clientKey = (id: string | number | undefined | null): string => (id === undefined || id === null || id === '' ? '' : 'c' + hashText(String(id).trim().toLowerCase()));

/** "100 characters" in a message → 100. */
export function maxFromMessage(message: string): number | undefined {
  const m = message.match(/(\d+)\s*(?:characters|chars|letters|حرف)/i) ?? message.match(/(?:exceed|longer than|more than|max(?:imum)?)\D{0,12}(\d+)/i);
  const n = m ? Number(m[1]) : NaN;
  return n > 0 ? n : undefined;
}

// --- Which column -----------------------------------------------------------------

const FIELD_WORDS: readonly [RegExp, string][] = [
  [/\b(unit|uom|measure)/i, 'unit'],
  [/barcode/i, 'barcode'],
  [/supplier/i, 'supplier'],
  [/brand/i, 'brand'],
  [/sub.?sub.?categor/i, 'sub_subcategory'],
  [/sub.?categor/i, 'subcategory'],
  [/categor/i, 'category'],
  [/wholesale/i, 'wholesale_price'],
  [/(retail|selling)?\s*price/i, 'retail_price'],
  [/cost/i, 'cost'],
  [/(quantity|qty|stock)/i, 'qty'],
  [/image|url/i, 'image_urls'],
  [/description/i, 'description'],
  [/tax/i, 'tax'],
  [/\bsku\b/i, 'sku'],
  [/name/i, 'name'],
];

const ROW_IDENTITY = new Set(['name', 'name_en', 'sku', 'barcode', 'description', 'image_urls']);

/** The field a message is about, from its words. */
export function fieldFromMessage(message: string): string | undefined {
  return FIELD_WORDS.find(([re]) => re.test(message))?.[1];
}

/**
 * The column the rejected rows share and the accepted rows do not: the field
 * where every rejected row has a value no accepted row has. The message's
 * words win when they name a field that is in the file.
 */
export function guessField(message: string, rejected: readonly Record<string, unknown>[], accepted: readonly Record<string, unknown>[], fields: readonly string[]): string | null {
  const said = fieldFromMessage(message);
  if (said && fields.includes(said)) return said;
  let best: { field: string; score: number } | null = null;
  // Names, SKUs and barcodes differ on every row — they never tell which column is wrong.
  for (const f of fields.filter((x) => !ROW_IDENTITY.has(x))) {
    const ok = new Set(accepted.map((r) => normValue(r[f])));
    const vals = rejected.map((r) => normValue(r[f]));
    if (!vals.length || vals.every((v) => v === '')) continue;
    const odd = vals.filter((v) => v !== '' && !ok.has(v)).length / vals.length;
    if (odd > (best?.score ?? 0.5)) best = { field: f, score: odd };
  }
  return best?.field ?? said ?? null;
}

// --- Rules ---------------------------------------------------------------------------

export type RuleMatch =
  | { kind: 'learned'; rule: LearnedRule }
  | { kind: 'builtin'; rule: BuiltinRule };

/** The rule for a message: a learned one for this client, then one for all, then a built-in one. */
export function matchRule(store: LearningStore, message: string, client = ''): RuleMatch | undefined {
  const key = messageKey(message);
  const learned = store.rules.filter((r) => r.enabled && r.key === key);
  const mine = learned.find((r) => client && r.scope === client) ?? learned.find((r) => r.scope === 'all');
  if (mine) return { kind: 'learned', rule: mine };
  const b = builtinRule(message, new Set(store.builtinOff));
  return b ? { kind: 'builtin', rule: b } : undefined;
}

export type Fix =
  | { kind: 'set'; value: string | number | null }
  | { kind: 'skip' }
  | { kind: 'ask'; suggestion?: string };

/**
 * The fix of one value under a rule; undefined when the rule does not touch it.
 * `rejected`: the value is known to be rejected (the re-upload) — then
 * clear/skip/ask apply without the "bad values" condition.
 */
export function fixFor(rule: Pick<LearnedRule, 'fix' | 'map' | 'max' | 'bad'>, value: unknown, rejected = false): Fix | undefined {
  const text = String(value ?? '').trim();
  const norm = normValue(value);
  const tooLong = rule.max !== undefined && text.length > rule.max;
  const isBad = rejected || tooLong || (!!norm && !!rule.bad?.includes(hashText(norm)));
  switch (rule.fix) {
    case 'replace': {
      const to = rule.map?.[norm];
      return to !== undefined && to !== text ? { kind: 'set', value: to } : undefined;
    }
    case 'truncate':
      return rule.max !== undefined && text.length > rule.max ? { kind: 'set', value: text.slice(0, rule.max).trim() } : undefined;
    case 'number': {
      if (!text) return undefined;
      const n = parseLocaleNumber(value);
      return n !== null && String(n) !== text ? { kind: 'set', value: n } : undefined;
    }
    case 'clear':
      return text && isBad ? { kind: 'set', value: null } : undefined;
    case 'skip':
      return isBad ? { kind: 'skip' } : undefined;
    case 'ask':
      return isBad ? { kind: 'ask', suggestion: tooLong && rule.max ? text.slice(0, rule.max).trim() : undefined } : undefined;
  }
}

/** A built-in rule's fix as a learned-rule shape (the re-upload uses both alike). */
export function builtinAsRule(b: BuiltinRule): Pick<LearnedRule, 'fix' | 'field'> | undefined {
  return b.fix && b.field ? { fix: b.fix, field: b.field } : undefined;
}

// --- Grouping the rejected rows -------------------------------------------------------

export interface RejectionLike {
  message: string;
  sku?: string;
  row?: number;
  name?: string;
}

export interface RejectGroup<R extends RejectionLike = RejectionLike> {
  key: string;
  sample: string;
  items: R[];
  match?: RuleMatch;
  /** known: a rule fixes it; existing: already in the account; new: no rule; info: a built-in note without a fix. */
  status: 'known' | 'existing' | 'new' | 'info';
}

export function groupRejections<R extends RejectionLike>(rejected: readonly R[], store: LearningStore, client = ''): RejectGroup<R>[] {
  const by = new Map<string, RejectGroup<R>>();
  for (const r of rejected) {
    const key = messageKey(r.message);
    let g = by.get(key);
    if (!g) {
      const match = matchRule(store, r.message, client);
      const status: RejectGroup['status'] = !match ? 'new'
        : match.kind === 'learned' ? 'known'
        : match.rule.existing ? 'existing'
        : match.rule.fix ? 'known' : 'info';
      g = { key, sample: r.message, items: [], match, status };
      by.set(key, g);
    }
    g.items.push(r);
  }
  const order = { new: 0, info: 1, known: 2, existing: 3 };
  return [...by.values()].sort((a, b) => order[a.status] - order[b.status] || b.items.length - a.items.length);
}

// --- Teaching and recording -------------------------------------------------------------

export interface TeachInput {
  key: string;
  sample: string;
  field: string | null;
  fix: FixType;
  map?: Record<string, string>;
  max?: number;
  explain: string;
  scope: string;
  /** The values the platform rejected (kept as hashes). */
  values?: readonly unknown[];
  rows: number;
}

let seq = 0;
const newId = (now: Date) => `r${now.getTime().toString(36)}${(seq++).toString(36)}`;

/** Saves a rule (replacing one for the same message and scope) and clears the message from the inbox. */
export function teach(store: LearningStore, input: TeachInput, now = new Date()): LearningStore {
  const when = now.toISOString();
  const map = input.fix === 'replace' && input.map
    ? Object.fromEntries(Object.entries(input.map).map(([k, v]) => [normValue(k), String(v).trim()]).filter(([k, v]) => k && v))
    : undefined;
  const bad = ['clear', 'skip', 'ask'].includes(input.fix)
    ? [...new Set((input.values ?? []).map(normValue).filter(Boolean).map(hashText))].slice(0, MAX_BAD)
    : undefined;
  const old = store.rules.find((r) => r.key === input.key && r.scope === input.scope);
  const rule: LearnedRule = {
    id: old?.id ?? newId(now), key: input.key, sample: input.sample, field: input.field, fix: input.fix,
    ...(map ? { map } : {}), ...(input.max ? { max: input.max } : {}), ...(bad ? { bad } : {}),
    explain: input.explain.trim(), scope: input.scope || 'all', enabled: true,
    uploads: (old?.uploads ?? 0) + 1, rows: (old?.rows ?? 0) + input.rows, fixed: old?.fixed ?? 0,
    created: old?.created ?? when, last: when,
  };
  return {
    ...store,
    rules: [...store.rules.filter((r) => r !== old), rule],
    inbox: store.inbox.filter((i) => i.key !== input.key),
  };
}

/**
 * One upload's rejected rows into the store: counts on the rules that matched,
 * new messages into the inbox, and the upload's rejection rate.
 */
export function recordUpload(store: LearningStore, input: { rows: number; groups: readonly RejectGroup[] }, now = new Date()): LearningStore {
  const when = now.toISOString();
  const rules = store.rules.map((r) => {
    const g = input.groups.find((x) => x.match?.kind === 'learned' && x.match.rule.id === r.id);
    return g ? { ...r, uploads: r.uploads + 1, rows: r.rows + g.items.length, last: when } : r;
  });
  const inbox = [...store.inbox];
  for (const g of input.groups) {
    if (g.status !== 'new') continue;
    const i = inbox.findIndex((x) => x.key === g.key);
    if (i >= 0) inbox[i] = { ...inbox[i], rows: inbox[i].rows + g.items.length, uploads: inbox[i].uploads + 1, last: when, sample: g.sample };
    else inbox.push({ key: g.key, sample: g.sample, rows: g.items.length, uploads: 1, last: when });
  }
  const rejected = input.groups.reduce((n, g) => n + g.items.length, 0);
  return {
    ...store,
    rules,
    inbox: inbox.slice(-MAX_INBOX),
    stats: [...store.stats, { when, rows: input.rows, rejected }].slice(-MAX_STATS),
  };
}

/** Adds to a rule's "fixed rows" count. */
export function countFixed(store: LearningStore, fixed: Readonly<Record<string, number>>): LearningStore {
  if (!Object.keys(fixed).length) return store;
  return { ...store, rules: store.rules.map((r) => (fixed[r.id] ? { ...r, fixed: r.fixed + fixed[r.id] } : r)) };
}

export function setRule(store: LearningStore, id: string, patch: Partial<Pick<LearnedRule, 'enabled' | 'scope' | 'explain'>>): LearningStore {
  return { ...store, rules: store.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) };
}

export function removeRule(store: LearningStore, id: string): LearningStore {
  return { ...store, rules: store.rules.filter((r) => r.id !== id) };
}

export function setBuiltin(store: LearningStore, id: string, enabled: boolean): LearningStore {
  const off = new Set(store.builtinOff);
  if (enabled) off.delete(id); else off.add(id);
  return { ...store, builtinOff: [...off] };
}

export function dismissInbox(store: LearningStore, key: string): LearningStore {
  return { ...store, inbox: store.inbox.filter((i) => i.key !== key) };
}

// --- Before the next upload (phase 3) ---------------------------------------------------

export interface LearnedFix {
  ruleId: string;
  field: string;
  col: number;
  row: number;
  from: string;
  fix: Fix;
}

/** What the learned rules do to a sheet before it is uploaded. */
export function learnedFixes(rows: readonly (readonly unknown[])[], fields: Readonly<Record<string, readonly number[] | undefined>>, store: LearningStore, client = ''): LearnedFix[] {
  const out: LearnedFix[] = [];
  const rules = store.rules.filter((r) => r.enabled && r.field && (r.scope === 'all' || (client && r.scope === client)));
  // A client's own rule wins over the one for all, message by message.
  const chosen = rules.filter((r) => r.scope !== 'all' || !rules.some((x) => x.key === r.key && x.scope !== 'all'));
  for (const rule of chosen) {
    const col = fields[rule.field!]?.[0];
    if (col === undefined) continue;
    rows.forEach((row, i) => {
      const fix = fixFor(rule, row[col]);
      if (fix) out.push({ ruleId: rule.id, field: rule.field!, col, row: i, from: String(row[col] ?? ''), fix });
    });
  }
  return out;
}

// --- Column names (phase 2) -------------------------------------------------------------

export const headerKey = (h: unknown) => normValue(h).replace(/[\s_\-:*()]+/g, ' ').trim();

/** The user picked `field` for a column named `header`. */
export function recordAlias(store: LearningStore, header: string, field: string | null, now = new Date()): LearningStore {
  const key = headerKey(header);
  if (!key) return store;
  const aliases = { ...store.aliases };
  if (!field) delete aliases[key];
  else aliases[key] = { field, header: header.trim(), count: (aliases[key]?.field === field ? aliases[key].count : 0) + 1, last: now.toISOString() };
  return { ...store, aliases };
}

export function removeAlias(store: LearningStore, key: string): LearningStore {
  const aliases = { ...store.aliases };
  delete aliases[key];
  return { ...store, aliases };
}

/** header (as in the file) → field, for the headers the tool has learned. */
export function aliasesFor(store: LearningStore, headers: readonly unknown[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of headers) {
    const a = store.aliases[headerKey(h)];
    if (a) out[String(h ?? '').trim()] = a.field;
  }
  return out;
}

// --- Sharing --------------------------------------------------------------------------------

export interface RulesFile {
  kind: 'rewaa-helper-rules';
  version: 1;
  exported: string;
  rules: LearnedRule[];
  builtinOff: string[];
  aliases: Record<string, Alias>;
}

/** The rules to share — no inbox, no counts of this device's uploads. */
export function exportRules(store: LearningStore, now = new Date()): string {
  const file: RulesFile = { kind: 'rewaa-helper-rules', version: 1, exported: now.toISOString(), rules: store.rules, builtinOff: store.builtinOff, aliases: store.aliases };
  return JSON.stringify(file, null, 2);
}

const FIX_TYPES: readonly FixType[] = ['replace', 'clear', 'truncate', 'number', 'skip', 'ask'];

function validRule(r: unknown): r is LearnedRule {
  const x = r as LearnedRule;
  return !!x && typeof x.id === 'string' && typeof x.key === 'string' && typeof x.sample === 'string'
    && FIX_TYPES.includes(x.fix) && typeof x.scope === 'string' && (x.field === null || typeof x.field === 'string')
    && (x.map === undefined || (typeof x.map === 'object' && Object.values(x.map).every((v) => typeof v === 'string')))
    && (x.bad === undefined || (Array.isArray(x.bad) && x.bad.every((v) => typeof v === 'string')));
}

/**
 * Merges a shared rules file: a rule for the same message and scope is
 * replaced when the file's is newer. Throws on a file that is not a rules file.
 */
export function importRules(store: LearningStore, json: string): { store: LearningStore; added: number; updated: number; aliases: number } {
  let file: RulesFile;
  try { file = JSON.parse(json); } catch { throw new Error('not a JSON file'); }
  if (file?.kind !== 'rewaa-helper-rules' || file.version !== 1 || !Array.isArray(file.rules)) throw new Error('not a Rewaa Helper rules file');
  let added = 0; let updated = 0;
  const rules = [...store.rules];
  for (const raw of file.rules) {
    if (!validRule(raw)) continue;
    const r: LearnedRule = { ...raw, explain: String(raw.explain ?? ''), enabled: raw.enabled !== false, uploads: Number(raw.uploads) || 0, rows: Number(raw.rows) || 0, fixed: Number(raw.fixed) || 0, created: String(raw.created ?? ''), last: String(raw.last ?? '') };
    const i = rules.findIndex((x) => x.key === r.key && x.scope === r.scope);
    if (i < 0) { rules.push(r); added++; } else if (r.last > rules[i].last) { rules[i] = { ...r, id: rules[i].id }; updated++; }
  }
  const aliases = { ...store.aliases };
  let aliasCount = 0;
  for (const [k, a] of Object.entries(file.aliases ?? {})) {
    if (!a || typeof a.field !== 'string' || typeof a.header !== 'string') continue;
    if (!aliases[k] || String(a.last) > aliases[k].last) { aliases[k] = { field: a.field, header: a.header, count: Number(a.count) || 1, last: String(a.last ?? '') }; aliasCount++; }
  }
  const off = new Set([...store.builtinOff, ...(Array.isArray(file.builtinOff) ? file.builtinOff.filter((x) => BUILTIN_RULES.some((b) => b.id === x)) : [])]);
  return { store: { ...store, rules, aliases, builtinOff: [...off] }, added, updated, aliases: aliasCount };
}

/** A stored value read back; anything unexpected gives an empty store. */
export function parseStore(raw: string | null): LearningStore {
  if (!raw) return EMPTY_LEARNING;
  try {
    const s = JSON.parse(raw) as LearningStore;
    if (s?.version !== 1) return EMPTY_LEARNING;
    return {
      version: 1,
      rules: Array.isArray(s.rules) ? s.rules.filter(validRule) : [],
      builtinOff: Array.isArray(s.builtinOff) ? s.builtinOff.filter((x) => typeof x === 'string') : [],
      aliases: s.aliases && typeof s.aliases === 'object' ? s.aliases : {},
      inbox: Array.isArray(s.inbox) ? s.inbox : [],
      stats: Array.isArray(s.stats) ? s.stats : [],
    };
  } catch {
    return EMPTY_LEARNING;
  }
}

/** Rejected share per upload (0–1), oldest first. */
export const rejectionRates = (store: LearningStore): number[] => store.stats.map((s) => (s.rows ? s.rejected / s.rows : 0));
