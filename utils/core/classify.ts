/**
 * Splitting a sheet's rows into Rewaa product kinds: simple, simple with packs,
 * variable (one product, several variants) and composite.
 *
 * In order, first match wins:
 *   1. ingredient columns filled            → composite
 *   2. a Salla-style row type (منتج / خيار) → the خيار rows are variants of the منتج above;
 *      a row type "simple" (a platform export) → simple, whatever its name says
 *   3. an option value filled               → variable, grouped by parent name (or name)
 *   4. pack label or size filled            → simple with packs
 *   5. the same base name with size or temperature words (`برجر صغير`,
 *      `برجر كبير`)                          → variable, option "الحجم" / "النوع"
 *   6. otherwise                             → simple
 *
 * Step 5 is a guess, so it is marked `uncertain` when the guess could be wrong:
 * the rows sit in different categories (`لاتيه حار` under hot drinks,
 * `لاتيه بارد` under cold ones). The user decides those.
 */
import { NAMELESS } from './validate';
import { variableSafeName } from './text';

export type GroupKind = 'simple' | 'packs' | 'variable' | 'composite';

export interface ProductGroup {
  kind: GroupKind;
  /** Product name: the parent name for a variable product. */
  name: string;
  /** Row indices into `rows`, in file order. */
  rows: number[];
  /** Variable products: the option names (`الحجم`) and each row's values. */
  options?: string[];
  values?: string[][];
  /** Why the rows were grouped this way. */
  why: string;
  /** Set when the tool is not sure; `choices[0]` is the default it applied. */
  uncertain?: { reason: string; choices: GroupKind[] };
  /** A simple product split out of a variable group: that group's index in the classification. */
  from?: number;
  /** The name to write when the row's own name is blank or shared by the group's other rows. */
  rename?: string;
}

export interface Classification {
  groups: ProductGroup[];
  counts: { simple: number; packs: number; variable: number; variants: number; composite: number; uncertain: number };
}

type FieldIndex = Readonly<Record<string, readonly number[] | undefined>>;

const SIZE_WORDS = ['صغير', 'صغيره', 'وسط', 'متوسط', 'كبير', 'كبيره', 'جامبو', 'عائلي', 'small', 'medium', 'large', 'regular', 'xl', 'xxl'];
const TEMP_WORDS = ['حار', 'ساخن', 'بارد', 'مثلج', 'hot', 'iced', 'cold'];
const SEPARATORS = /\s*(?:[-–—|/(),]|\s)\s*/;

const cell = (row: readonly unknown[], idx: readonly number[] | undefined) =>
  idx && idx.length ? String(row[idx[0]] ?? '').trim() : '';

const norm = (s: string) => s.toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();

/** `برجر لحم - كبير` → `{ base: 'برجر لحم', word: 'كبير', option: 'الحجم' }`, or null. */
export function splitSizeWord(name: string): { base: string; word: string; option: 'الحجم' | 'النوع' } | null {
  const cleaned = name.replace(/[)\]]+$/, '').trim();
  const parts = cleaned.split(SEPARATORS).filter(Boolean);
  if (parts.length < 2) return null;
  const last = norm(parts[parts.length - 1]);
  const option = SIZE_WORDS.includes(last) ? 'الحجم' : TEMP_WORDS.includes(last) ? 'النوع' : null;
  if (!option) return null;
  const base = cleaned.slice(0, cleaned.toLowerCase().lastIndexOf(parts[parts.length - 1].toLowerCase())).replace(/[\s\-–—|/(,]+$/, '').trim();
  return base ? { base, word: parts[parts.length - 1], option } : null;
}

function filled(row: readonly unknown[], fields: FieldIndex, pattern: RegExp): boolean {
  return Object.entries(fields).some(([k, idx]) => pattern.test(k) && cell(row, idx) !== '');
}

/**
 * `headers`, when given, names an option after its column (`الحجم`) when the
 * sheet has no separate option-name column.
 */
export function classifyProducts(rows: readonly (readonly unknown[])[], fields: FieldIndex, headers?: readonly string[]): Classification {
  const groups: ProductGroup[] = [];
  const assigned = new Set<number>();
  const nameOf = (r: number) => cell(rows[r], fields.name);

  // 1. Composite.
  rows.forEach((row, r) => {
    if (filled(row, fields, /^ingredient\d+_(sku|rate|name)$/)) {
      groups.push({ kind: 'composite', name: nameOf(r), rows: [r], why: 'أعمدة مكونات' });
      assigned.add(r);
    }
  });

  // 2. Salla-style parent/option rows.
  if (fields.row_type?.length) {
    let parent: ProductGroup | null = null;
    rows.forEach((row, r) => {
      if (assigned.has(r)) return;
      const t = norm(cell(row, fields.row_type));
      if (t === 'منتج' || t === 'product') {
        parent = { kind: 'variable', name: nameOf(r), rows: [], why: 'صف منتج تحته صفوف خيار', options: [], values: [] };
        groups.push(parent);
        (parent as ProductGroup & { parentRow?: number }).parentRow = r;
        assigned.add(r);
      } else if ((t === 'خيار' || t === 'option' || t === 'variant') && parent) {
        parent.rows.push(r);
        assigned.add(r);
      } else if (t === 'simple' || t === 'بسيط' || t === 'منتج بسيط') {
        // The file says so (a platform export's "type" column): never guessed
        // into a variable product by its size word in step 5.
        parent = null;
        groups.push({ kind: 'simple', name: nameOf(r), rows: [r], why: 'النوع في الملف: simple' });
        assigned.add(r);
      }
    });
    // A منتج with no خيار rows is a simple product.
    for (const g of groups) {
      const pr = (g as ProductGroup & { parentRow?: number }).parentRow;
      if (pr !== undefined && g.rows.length === 0) {
        g.kind = 'simple';
        g.rows = [pr];
        g.why = 'صف منتج بدون خيارات';
        delete g.options;
        delete g.values;
      }
      delete (g as ProductGroup & { parentRow?: number }).parentRow;
    }
  }

  // 3. Explicit option values.
  const optionKeys = Object.keys(fields).filter((k) => /^option\d_value$/.test(k)).sort();
  if (optionKeys.length) {
    const byParent = new Map<string, number[]>();
    rows.forEach((row, r) => {
      if (assigned.has(r) || !optionKeys.some((k) => cell(row, fields[k]))) return;
      const parent = cell(row, fields.parent_name) || nameOf(r);
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent)!.push(r);
    });
    for (const [name, rs] of byParent) {
      const options = optionKeys.map((k) => cell(rows[rs[0]], fields[k.replace('_value', '_name')]) || (headers && fields[k]?.length ? String(headers[fields[k]![0]] ?? '').trim() : '') || `خيار ${k[6]}`);
      const values = rs.map((r) => optionKeys.map((k) => cell(rows[r], fields[k])));
      groups.push({ kind: 'variable', name, rows: rs, options, values, why: 'أعمدة خيارات فيها قيم' });
      rs.forEach((r) => assigned.add(r));
    }
  }

  // 4. Packs.
  rows.forEach((row, r) => {
    if (assigned.has(r)) return;
    if (filled(row, fields, /^pack\d_(label|size)$/)) {
      groups.push({ kind: 'packs', name: nameOf(r), rows: [r], why: 'أعمدة حزمة' });
      assigned.add(r);
    }
  });

  // 5. Same base name with size / temperature words.
  const bySize = new Map<string, { rows: number[]; words: string[]; option: string; base: string }>();
  rows.forEach((row, r) => {
    if (assigned.has(r)) return;
    const name = nameOf(r);
    const split = splitSizeWord(name);
    if (!split) return;
    const key = `${norm(split.base)}|${split.option}`;
    if (!bySize.has(key)) bySize.set(key, { rows: [], words: [], option: split.option, base: split.base });
    const g = bySize.get(key)!;
    g.rows.push(r);
    g.words.push(split.word);
  });
  for (const g of bySize.values()) {
    const distinct = new Set(g.words.map(norm));
    if (g.rows.length < 2 || distinct.size < g.rows.length) {
      // One size only, or the same size twice: not a variable product. Not
      // asked about either — measured on real task files, "ساطور" next to
      // "ساطور كبير" is nearly always two products, and asking flooded the
      // review with ~2,000 questions.
      for (const r of g.rows) {
        groups.push({ kind: 'simple', name: nameOf(r), rows: [r], why: 'اسم فيه كلمة حجم بدون أحجام أخرى' });
        assigned.add(r);
      }
      continue;
    }
    const categories = new Set(g.rows.map((r) => norm(cell(rows[r], fields.category))).filter(Boolean));
    const uncertain = categories.size > 1
      ? { reason: 'نفس الاسم الأساسي لكن تصنيف مختلف', choices: ['variable', 'simple'] as GroupKind[] }
      : undefined;
    groups.push({
      kind: 'variable', name: variableSafeName(g.base), rows: g.rows, options: [g.option], values: g.words.map((w) => [w]),
      why: `نفس الاسم + ${g.option === 'الحجم' ? 'كلمة حجم' : 'حار/بارد'}`, ...(uncertain ? { uncertain } : {}),
    });
    g.rows.forEach((r) => assigned.add(r));
  }

  // 6. Simple.
  rows.forEach((_row, r) => {
    if (!assigned.has(r)) groups.push({ kind: 'simple', name: nameOf(r), rows: [r], why: 'منتج عادي' });
  });

  groups.sort((a, b) => a.rows[0] - b.rows[0]);
  const counts = { simple: 0, packs: 0, variable: 0, variants: 0, composite: 0, uncertain: 0 };
  for (const g of groups) {
    counts[g.kind] += 1;
    if (g.kind === 'variable') counts.variants += g.rows.length;
    if (g.uncertain) counts.uncertain += 1;
  }
  return { groups, counts };
}

/**
 * One simple product per row of a variable group. A row keeps its own name; when that
 * name is the same as another row's (option columns) it is named `<product> - <option
 * values>` so every simple product has its own name. A row with no name of its own
 * (Salla option rows) is left to phase 3, which names it "منتج بدون اسم – SKU", so the
 * nameless-products report matches the file.
 */
function splitToSimple(g: ProductGroup, i: number, nameOfRow: (r: number) => string, why: string): ProductGroup[] {
  const own = g.rows.map((r) => nameOfRow(r).trim());
  const times = new Map<string, number>();
  for (const o of own) times.set(norm(o), (times.get(norm(o)) ?? 0) + 1);
  return g.rows.map((r, k) => {
    if (!own[k]) return { kind: 'simple', name: NAMELESS, rows: [r], why, from: i };
    const values = (g.values?.[k] ?? []).filter(Boolean).join(' / ');
    const rename = times.get(norm(own[k]))! > 1 && values && g.name.trim() ? `${g.name.trim()} - ${values}` : '';
    return { kind: 'simple', name: rename || own[k], rows: [r], why, from: i, ...(rename ? { rename } : {}) };
  });
}

/**
 * Apply the user's answers: an uncertain group's choice, a variable group the user
 * wants as simple products (any variable group, sure or not), and `allSimple`, which
 * splits every variable product into simple ones (packs and composites stay).
 * Returns the new groups and recomputed counts; other groups are untouched.
 */
export function applyDecisions(c: Classification, decisions: ReadonlyMap<number, GroupKind>, nameOfRow: (r: number) => string, opts: { allSimple?: boolean } = {}): Classification {
  const groups: ProductGroup[] = [];
  c.groups.forEach((g, i) => {
    const choice = decisions.get(i);
    const kind = g.uncertain || g.kind === 'variable' ? choice ?? g.kind : g.kind;
    if (g.kind === 'variable' && (kind === 'simple' || (opts.allSimple && kind === 'variable'))) {
      groups.push(...splitToSimple(g, i, nameOfRow, kind === 'simple' ? 'قرارك: منتجات بسيطة' : 'كل المنتجات بسيطة'));
      return;
    }
    if (!g.uncertain || !choice || choice === g.kind) {
      groups.push(choice && g.uncertain ? { ...g, uncertain: undefined } : g);
      return;
    }
    // A variable group answered "simple" was split above; any other answer changes the kind.
    groups.push({ ...g, kind: choice, uncertain: undefined, why: 'قرارك' });
  });
  const counts = { simple: 0, packs: 0, variable: 0, variants: 0, composite: 0, uncertain: 0 };
  for (const g of groups) {
    counts[g.kind] += 1;
    if (g.kind === 'variable') counts.variants += g.rows.length;
    if (g.uncertain) counts.uncertain += 1;
  }
  return { groups, counts };
}
