/**
 * Phase 5 — the backdoor (magic) link and the platform's import result.
 *
 * Pure. Rules from the Account Setup userscript (4.28):
 *   - a link is `https://platform.rewaatech.com/magic-link-login?code=<JWT>`;
 *     the JWT payload (not verified here — the platform does that) gives the
 *     email and the expiry;
 *   - a link is only used for the task's own Super-admin email: a link pasted
 *     for another account would change THAT account;
 *   - it must have ≥ 30 min left; a link without an expiry counts for 60 min
 *     after its note was written; links on admin.* are not customer links.
 */

export const LINK_MIN_LEFT_MIN = 30;
export const MAX_LINK_AGE_MIN = 60;
const LINK_RE = /https?:\/\/[^\s"'<>]*rewaatech\.com[^\s"'<>]*/gi;

export interface LinkInfo {
  email?: string;
  /** ms since epoch */
  iat?: number;
  exp?: number;
}

function b64urlJson(part: string): Record<string, unknown> | null {
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const bin = atob(pad);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The magic-link code (JWT) of a link, or null. */
export function linkCode(link: string): string | null {
  try {
    const u = new URL(link);
    if (!/magic-link-login/.test(u.pathname)) return null;
    return u.searchParams.get('code');
  } catch {
    return null;
  }
}

/** Email and times from the link's JWT payload. */
export function linkInfo(link: string): LinkInfo | null {
  const code = linkCode(link);
  const payload = code?.split('.')[1];
  const j = payload ? b64urlJson(payload) : null;
  if (!j) return null;
  return {
    email: typeof j.email === 'string' ? j.email : undefined,
    iat: typeof j.iat === 'number' ? j.iat * 1000 : undefined,
    exp: typeof j.exp === 'number' ? j.exp * 1000 : undefined,
  };
}

export interface NoteLike {
  id?: string;
  Note_Title?: string | null;
  Note_Content?: string | null;
  Created_Time?: string;
}

export interface FoundLink {
  link: string;
  email: string;
  exp?: number;
  noteId?: string;
}

export type LinkProblem = 'none' | 'expired' | 'other-email' | 'capital-email';

/**
 * The newest still-valid customer link for `email` in the task notes.
 * `problem` says why nothing was found, when a link was there.
 */
export function findBackdoorLink(notes: readonly NoteLike[], email: string, now = Date.now()): { found?: FoundLink; problem: LinkProblem } {
  const want = email.trim().toLowerCase();
  const sorted = [...notes].sort((a, b) => new Date(b.Created_Time ?? 0).getTime() - new Date(a.Created_Time ?? 0).getTime());
  let problem: LinkProblem = 'none';
  for (const n of sorted) {
    const links = (String(n.Note_Content ?? '').replace(/&amp;/g, '&').match(LINK_RE) ?? []);
    for (const link of links) {
      let host = '';
      try { host = new URL(link).hostname; } catch { continue; }
      if (/^admin\./i.test(host) || !linkCode(link)) continue;
      const info = linkInfo(link);
      if (!info?.email) continue;
      if (info.email.toLowerCase() !== want) { problem = problem === 'none' ? 'other-email' : problem; continue; }
      // The platform cannot log in with an email that has capitals in the link.
      if (info.email !== info.email.toLowerCase()) { problem = 'capital-email'; continue; }
      const created = new Date(n.Created_Time ?? 0).getTime();
      const valid = info.exp ? info.exp - now > LINK_MIN_LEFT_MIN * 60_000 : now - created <= MAX_LINK_AGE_MIN * 60_000;
      if (!valid) { problem = 'expired'; continue; }
      return { found: { link, email: info.email, exp: info.exp, noteId: n.id }, problem: 'none' };
    }
  }
  return { problem };
}

// --- Import result (CSV) -------------------------------------------------------

/** Minimal CSV parser: quotes, "" escapes, CR/LF. */
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

export interface ImportRejection {
  /** Row number in the uploaded file, when the platform gives it. */
  row?: number;
  sku?: string;
  name?: string;
  message: string;
}

/** Rejected rows from the platform's import result CSV (columns errors / sku / product name / rowid). */
export function parseImportResult(csv: string): { rows: number; rejected: ImportRejection[] } {
  const all = parseCsv(csv);
  if (!all.length) return { rows: 0, rejected: [] };
  const head = all[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => head.indexOf(name);
  const cErr = col('errors'); const cSku = col('sku'); const cName = col('product name'); const cRow = col('rowid');
  const rejected: ImportRejection[] = [];
  for (const r of all.slice(1)) {
    const errors = cErr >= 0 ? (r[cErr] ?? '').trim() : '';
    if (!errors) continue;
    const message = errors.split('|')[0].trim();
    const sku = (cSku >= 0 ? r[cSku]?.trim() : '') || message.match(/SKU:\s*([^)\s]+)\)/i)?.[1];
    const rowMatch = cRow >= 0 ? (r[cRow] ?? '').match(/-(\d+)\s*$/) : null;
    rejected.push({
      message,
      sku: sku || undefined,
      name: cName >= 0 ? r[cName]?.trim() || undefined : undefined,
      row: rowMatch ? Number(rowMatch[1]) : undefined,
    });
  }
  return { rows: all.length - 1, rejected };
}
