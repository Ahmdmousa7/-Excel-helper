
import * as XLSX from 'xlsx';
import XLSX_STYLE from 'xlsx-js-style';
import { FileData, SheetData } from '../types';
import { scientificNumberOverride, plainNumberString } from '../utils/cellText';
import { readWorkbookBytes } from './workbookBytes';

export const readExcelFile = async (file: File): Promise<FileData> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target?.result as ArrayBuffer);
        // `cellNF` populates each cell's `z` (its number format). SheetJS leaves
        // it undefined otherwise, and without it a date is indistinguishable from
        // the number 46037 once the values are read — which is exactly how Smart
        // Lookup exported dates as serials (TD-045). It adds a format string per
        // formatted cell and changes no value.
        // readWorkbookBytes decodes a CSV as UTF-8 (falling back to Windows-1256)
        // before parsing; SheetJS alone read it as Latin-1 and turned Arabic into
        // mojibake (TD-050). Binary workbooks are parsed exactly as before.
        const workbook = readWorkbookBytes(data, file.name, { raw: true, cellNF: true });
        resolve({
          name: file.name,
          workbook: workbook,
          sheets: workbook.SheetNames,
        });
      } catch (error) {
        // A damaged file (seen on a real .xls whose shared-string table is cut
        // short) fails deep in the parser with "Cannot read properties of
        // undefined" — say what to do instead.
        const friendly = new Error(
          `ما قدرت أقرأ الملف "${file.name}" — يبدو إنه تالف. افتحه في Excel واحفظه باسم جديد بصيغة xlsx وارفعه مرة ثانية. ` +
          `(Could not read "${file.name}" — it looks damaged. Open it in Excel, save it as a new .xlsx and upload that.)`,
        );
        console.warn('[readExcelFile]', error);
        reject(friendly);
      }
    };
    reader.onerror = (error) => reject(error);
    reader.readAsArrayBuffer(file);
  });
};

export const fetchGoogleSheet = async (url: string): Promise<FileData> => {
  const idMatch = url.match(/\/d\/([a-zA-Z0-9-_]+)/);
  const id = idMatch ? idMatch[1] : null;

  if (!id) throw new Error("Invalid Google Sheet URL.");

  // Target: Export as XLSX to get all sheets
  const xlsxUrl = `https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`;
  
  // Proxy Strategy: Try primary (fast), then backup (reliable)
  const proxies = [
    { url: `https://corsproxy.io/?${encodeURIComponent(xlsxUrl)}`, type: 'blob' },
    { url: `https://api.allorigins.win/raw?url=${encodeURIComponent(xlsxUrl)}`, type: 'blob' }
  ];

  let lastError;

  for (const proxy of proxies) {
      try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 10000); // 10s timeout

          const response = await fetch(proxy.url, { signal: controller.signal });
          clearTimeout(timeoutId);

          if (!response.ok) throw new Error(`HTTP ${response.status}`);

          const arrayBuffer = await response.arrayBuffer();
          
          // Check for Access Denied (Google Login Page HTML)
          const firstBytes = new Uint8Array(arrayBuffer.slice(0, 50));
          const headerStr = String.fromCharCode(...firstBytes);
          if (headerStr.includes("<!DOCTYPE") || headerStr.includes("<html") || headerStr.includes("Sign in")) {
             throw new Error("Access Denied. Sheet must be Public (Anyone with link).");
          }

          const workbook = XLSX.read(arrayBuffer, { type: 'array', raw: true, cellNF: true });
          
          if (workbook.SheetNames.length === 0) throw new Error("Empty file.");

          return {
            name: `GSheet_${id.substring(0,6)}.xlsx`,
            workbook: workbook,
            sheets: workbook.SheetNames,
            spreadsheetId: id // Store ID for Write-Back operations
          };

      } catch (e: any) {
          console.warn("Proxy failed, trying next...", e.message);
          lastError = e;
          // If permission error, don't retry, it's final
          if (e.message.includes("Access Denied")) break;
      }
  }

  throw new Error(lastError?.message || "Failed to fetch Google Sheet. Check internet or privacy settings.");
};

/** The declared range cut down to its last non-empty cell (same start). */
export function usedRange(worksheet: any): string {
  const ref = worksheet['!ref'] || 'A1';
  const range = XLSX.utils.decode_range(ref);
  let maxR = range.s.r;
  let maxC = range.s.c;
  let any = false;
  for (const key of Object.keys(worksheet)) {
    if (key[0] === '!') continue;
    const cell = worksheet[key];
    // Formatting only, or an empty string with no formula: not data.
    if (!cell || cell.t === 'z' || ((cell.v === undefined || cell.v === '') && cell.f === undefined)) continue;
    const at = XLSX.utils.decode_cell(key);
    if (at.r > maxR) maxR = at.r;
    if (at.c > maxC) maxC = at.c;
    any = true;
  }
  // A dense sheet keeps its cells in `!data`, not as keys: keep its range. A
  // sheet whose cells are all formatting holds nothing — read just its first cell,
  // not the million rows its declared range may span.
  if (!any) return worksheet['!data'] ? ref : XLSX.utils.encode_cell(range.s);
  return XLSX.utils.encode_range({ s: range.s, e: { r: Math.min(maxR, range.e.r), c: Math.min(maxC, range.e.c) } });
}

/**
 * The Excel row (0-based) of `getSheetData`'s first row: a sheet whose range
 * starts lower (`B3:F90`) is read from there, so row numbers shown to the user
 * add this to match Excel.
 */
export function sheetFirstRow(workbook: any, sheetName: string): number {
  const worksheet = workbook?.Sheets?.[sheetName];
  return worksheet ? XLSX.utils.decode_range(usedRange(worksheet)).s.r : 0;
}

export const getSheetData = (workbook: any, sheetName: string, raw: boolean = false): SheetData => {
  const worksheet = workbook.Sheets[sheetName];
  if (!worksheet) return [];

  // Only up to the last cell that holds something: a real task file declared
  // A1:O1048472 (formatted empty rows to the bottom of Excel) for 195 rows of
  // data, and reading the declared range built a million rows — 13 s in Node,
  // a frozen tab in the browser. The start stays where it was, so row and
  // column positions do not move.
  const data = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: "", raw: raw, range: usedRange(worksheet) }) as any[][];

  if (!raw) {
    // TEXT MODE — SheetJS's own output, with ONE class of cell corrected.
    //
    // `sheet_to_json({ raw: false })` returns `w`, the text Excel would DISPLAY.
    // For long numbers that is lossy: Excel's General format switches to
    // scientific at 12 digits, so a 13-digit barcode arrives as "1.23457E+12" —
    // six significant digits. The previous code tried to rescue that by running
    // `Number()` on the scientific string, which produced 1234570000000: a wrong
    // barcode that still looks like a barcode. `cell.v` held the true value all
    // along (TD-038).
    //
    // The correction is an OVERRIDE, not a re-read. `data` keeps SheetJS's value
    // for every cell, and only a number whose displayed text is scientific is
    // replaced. An earlier attempt rebuilt every value from the cell and quietly
    // changed three other classes: error cells went from `""` to the literal
    // "#N/A" — so a broken VLOOKUP in a barcode column would export `#N/A` AS a
    // barcode — text cells lost display formats, and untyped cells stopped
    // yielding `defval`. Overriding instead makes "nothing else changes"
    // verifiable by reading these six lines.
    //
    // One further deliberate difference from the old code: a TEXT cell whose
    // content is literally "1.23E+12" is no longer expanded via `Number()`. Those
    // digits are already gone in the file; expanding them invents zeros.
    //
    // Column labels are hoisted because this runs on the main thread inside a
    // click handler, and `encode_cell` per cell allocates an object and a string
    // for every one of them — 800k allocations on the 40k-row sheet the e2e suite
    // already exercises.
    const range = XLSX.utils.decode_range(worksheet['!ref'] || 'A1');

    // Sized to the WIDEST row, not to `data[0]`. `defval: ""` makes every row the
    // full range width today, so the two agree — but that is SheetJS's invariant,
    // not this function's, and a short `colRefs` would silently stop correcting
    // the overhanging columns rather than fail.
    let width = 0;
    for (const row of data) if (row.length > width) width = row.length;
    const colRefs: string[] = [];
    for (let c = 0; c < width; c++) colRefs.push(XLSX.utils.encode_col(range.s.c + c));

    for (let r = 0; r < data.length; r++) {
      const rowRef = String(range.s.r + r + 1);
      for (let c = 0; c < data[r].length; c++) {
        const corrected = scientificNumberOverride(worksheet[colRefs[c] + rowRef]);
        if (corrected !== null) data[r][c] = corrected;
      }
    }
    return data;
  }

  // RAW MODE — numbers stay numbers, which is what Compare, Merge, Dedupe,
  // Duplicates and Clean need for arithmetic and key building. Raw values never
  // carry the scientific display text, so the corruption above cannot occur here;
  // the only guard needed is JavaScript's own switch to exponent form at 1e21,
  // which would otherwise reach the UI as "1e+21".
  //
  // ONE DELIBERATE CHANGE, stated because an earlier comment here wrongly claimed
  // there were none. The old loop had a second branch that ran `Number()` over
  // *string* cells matching scientific notation, so a text cell containing
  // "1.23E+12" reached these tools as "1230000000000". That branch is gone: those
  // digits are already lost in the file, and expanding them invents zeros. Such a
  // cell now arrives verbatim, consistent with text mode above.
  for (let r = 0; r < data.length; r++) {
    for (let c = 0; c < data[r].length; c++) {
      const val = data[r][c];
      if (typeof val === 'number' && /[eE]/.test(String(val))) {
        data[r][c] = plainNumberString(val);
      }
    }
  }

  return data;
};

export const createWorkbook = (): any => {
  return XLSX.utils.book_new();
};

export const appendSheet = (workbook: any, data: any[][], sheetName: string) => {
  const worksheet = XLSX.utils.aoa_to_sheet(data);
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
};

export const saveWorkbook = (workbook: any, filename: string) => {
  XLSX_STYLE.writeFile(workbook, filename);
};

/**
 * A workbook as bytes, written by the STYLE-capable library.
 *
 * `XLSX.write` from the plain library silently drops every cell's `s`, so a
 * workbook styled for a download and then written this way loses its formatting
 * with no error — which is what happened to Smart Lookup's batch ZIP: each part
 * file was built with a styled header that never reached the disk, while the
 * single-file path went through `saveWorkbook` and kept it.
 *
 * Use this anywhere a styled workbook needs to become a buffer rather than a
 * download.
 */
export const writeWorkbookBuffer = (workbook: any): ArrayBuffer =>
  XLSX_STYLE.write(workbook, { bookType: 'xlsx', type: 'array' });

export const cloneWorkbook = (workbook: any): any => {
  const wbOut = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  return XLSX.read(wbOut, { type: 'array' });
};
