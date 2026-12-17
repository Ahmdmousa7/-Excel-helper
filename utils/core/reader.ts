/**
 * One way to turn a sheet into headers + rows, for every tool that reads a
 * product file.
 *
 * Each tool used to assume the headers are on row 1. They are not when the
 * file is a Rewaa Quick Import template (a "required / optional" legend sits
 * above them) or a client sheet with a title and blank rows on top. This finds
 * the header row, drops blank rows, and says which Rewaa template — if any —
 * the sheet is.
 *
 * Works on the array-of-arrays `getSheetData(wb, sheet, true)` returns, so it
 * stays pure and testable; the cell-level fixes (scientific notation, dates)
 * stay in that reader.
 */
import { detectTemplate, type TemplateMatch } from './templates';

export interface ProductSheet {
  headers: string[];
  /** Data rows only: after the header row, blank rows removed. */
  rows: unknown[][];
  /** 0-based index of the header row in the original sheet. */
  headerRow: number;
  /** For each entry of `rows`, its 0-based row in the original sheet. */
  sourceRows: number[];
  template: TemplateMatch | null;
}

const isBlank = (v: unknown) => v === null || v === undefined || String(v).trim() === '';

export function isBlankRow(row: readonly unknown[] | undefined): boolean {
  return !row || row.every(isBlank);
}

/**
 * A sheet with no SKU column gets an empty one at the end, mapped to `sku`, so
 * the checks generate every SKU ("SKU missing — generated", for the user to
 * confirm). Without it the output had no SKU at all and phase 4 blocked every
 * row — 264 of the real sheets, after phase 3 had said "ready".
 */
export function withSkuColumn<F extends Readonly<Record<string, readonly number[] | undefined>>>(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
  fields: F,
): { headers: string[]; rows: unknown[][]; fields: F & { sku: readonly number[] } } {
  if (fields.sku?.length) return { headers: [...headers], rows: rows as unknown[][], fields: fields as F & { sku: readonly number[] } };
  // After the last column that holds anything — a row can run past the headers
  // (data under no header), and that data must not be overwritten.
  const at = rows.reduce((w, r) => Math.max(w, r.length), headers.length);
  const padded = [...headers];
  while (padded.length < at) padded.push('');
  return {
    headers: [...padded, 'SKU'],
    rows: rows.map((r) => { const row = [...r]; while (row.length < at) row.push(''); row[at] = ''; return row; }),
    fields: { ...fields, sku: [at] },
  };
}

/**
 * Columns that make a row part of a product: its identity (name, SKU, barcode)
 * or its place in a variable / pack / composite product. A Salla `خيار` row has
 * only an option value, and it is a variant, not template filler.
 */
const ROW_FIELD = /^(name|name_en|sku|barcode|variant_name|parent_name|row_type|option\d+_value|pack\d+_(sku|barcode)|ingredient\d+_sku)$/;

/**
 * The rows that are products: something in an identity or structure column (`ROW_FIELD`).
 * Measured on real task files: templates come with ~1,000 pre-filled rows
 * (tax, price 0, yes/no, a category) and no product — 64,000 rows across the
 * files were blocked as "empty name". Those rows are skipped, not reported.
 *
 * Nothing is skipped when no name / SKU / barcode column is mapped, or when
 * every row would go: the user has to fix the mapping, and needs to see rows.
 */
export function productRows(
  rows: readonly (readonly unknown[])[],
  sourceRows: readonly number[],
  fields: Readonly<Record<string, readonly number[] | undefined>>,
): { rows: unknown[][]; sourceRows: number[]; skipped: number; skippedRows: number[] } {
  const cols = Object.entries(fields).filter(([k]) => ROW_FIELD.test(k)).flatMap(([, c]) => c ?? []);
  const all = { rows: rows as unknown[][], sourceRows: [...sourceRows], skipped: 0, skippedRows: [] as number[] };
  if (!cols.length) return all;
  const keep = rows.map((row, i) => i).filter((i) => cols.some((c) => !isBlank(rows[i][c])));
  if (!keep.length || keep.length === rows.length) return all;
  const kept = new Set(keep);
  return {
    rows: keep.map((i) => rows[i] as unknown[]), sourceRows: keep.map((i) => sourceRows[i]), skipped: rows.length - keep.length,
    // The skipped rows' places in the file (0-based, like `sourceRows`), for the report and the note.
    skippedRows: sourceRows.filter((_, i) => !kept.has(i)),
  };
}

/**
 * The row most likely to hold headers, among the first `scanRows`.
 *
 * A header row is mostly text and is followed by data. Scored by the number of
 * non-blank TEXT cells; a row whose cells are mostly numbers is data. Ties go
 * to the earlier row. A single-cell row (a title) never wins over a wider one.
 */
export function findHeaderRow(rows: readonly (readonly unknown[])[], scanRows = 10): number {
  let best = 0;
  let bestScore = -1;
  for (let r = 0; r < Math.min(scanRows, rows.length); r++) {
    const row = rows[r] ?? [];
    const filled = row.filter((v) => !isBlank(v));
    const text = filled.filter((v) => typeof v === 'string' && !/^[\d\s.,+-]+$/.test(v)).length;
    if (filled.length < 2 || text < filled.length / 2) continue;
    // A legend row ("Required *", "", "Optional", …) is sparse; the headers under it are not.
    if (text > bestScore) {
      best = r;
      bestScore = text;
    }
  }
  return best;
}

/**
 * The Full template's row under the headers that says what each column takes
 * (`Text | required`, `Number`, `list yes no Default yes`) — found as the first
 * "product" in 170 real sheets. Most of its filled cells are such hints.
 */
const TYPE_HINT = /^((text|number|date)(\s*[|(,:].*|\s+-\s+.*)?|list(\s*\(.*\)|\s+(yes|no)\b.*)?|sku from\b.*)$/is;

export function isTypeHintRow(row: readonly unknown[] | undefined): boolean {
  const filled = (row ?? []).filter((v) => !isBlank(v)).map((v) => String(v).trim());
  if (filled.length < 3) return false;
  const hints = filled.filter((v) => TYPE_HINT.test(v)).length;
  return hints >= filled.length * 0.6;
}

export function readProductSheet(rows: readonly (readonly unknown[])[]): ProductSheet {
  const template = detectTemplate(rows);
  const headerRow = template ? template.headerRow : findHeaderRow(rows);
  const headerCells = rows[headerRow] ?? [];
  const headers = headerCells.map((h) => String(h ?? '').trim());

  const data: unknown[][] = [];
  const sourceRows: number[] = [];
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r];
    if (isBlankRow(row)) continue;
    if (r <= headerRow + 2 && isTypeHintRow(row)) continue;
    data.push([...row]);
    sourceRows.push(r);
  }
  return { headers, rows: data, headerRow, sourceRows, template };
}
