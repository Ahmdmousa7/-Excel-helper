/** A phase 4 output file as .xlsx bytes (one sheet, as the Rewaa template). */
import * as XLSX from 'xlsx';
import { toSheetRows, type Cell, type OutputFile } from '../utils/core/output';

export function workbookBytes(f: OutputFile): Uint8Array {
  return rowsWorkbook(toSheetRows(f), f.sheetName);
}

/** Any rows as a one-sheet .xlsx (right-to-left for Arabic sheets). */
export function rowsWorkbook(rows: readonly (readonly Cell[])[], sheetName: string, rtl = false): Uint8Array {
  const wb = XLSX.utils.book_new();
  if (rtl) wb.Workbook = { Views: [{ RTL: true }] };
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows as Cell[][]), sheetName);
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
}

/** Several sheets in one .xlsx (the phase 6 report). */
export function sheetsWorkbook(sheets: readonly { name: string; rows: readonly (readonly Cell[])[] }[], rtl = false): Uint8Array {
  const wb = XLSX.utils.book_new();
  if (rtl) wb.Workbook = { Views: [{ RTL: true }] };
  for (const s of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(s.rows as Cell[][]);
    ws['!cols'] = (s.rows[0] ?? []).map((_, c) => ({ wch: Math.min(45, Math.max(10, ...s.rows.map((r) => String(r[c] ?? '').length + 2))) }));
    XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31));
  }
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
}
