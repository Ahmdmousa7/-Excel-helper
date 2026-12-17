/**
 * Phase 5 — Zoho CRM, through the open task tab.
 *
 * Every call runs inside the CRM page (same origin, the user's own session,
 * CSRF token from the page cookie) — the userscript's way; there is no OAuth
 * and nothing is stored. Module `Data_Collection` = AccountSetup DataUpload.
 *
 * `ZohoCall` is the transport, so tests can replace the tab.
 */
import { runInTab } from './chromeBridge';
import type { NoteLike } from '../../utils/core/backdoor';

export interface ZohoFile { name: string; mime: string; base64: string }
export interface ZohoRequest { method: 'GET' | 'POST' | 'PUT'; path: string; body?: unknown; file?: ZohoFile }
export type ZohoCall = (req: ZohoRequest) => Promise<unknown>;

/** Runs in the CRM page. Self-contained: no outside names. */
async function inPage(req: ZohoRequest): Promise<{ ok: boolean; status: number; json: unknown; error?: string }> {
  try {
    const org = location.pathname.match(/\/crm\/org(\d+)/)?.[1];
    const csrf = document.cookie.match(/(?:^|;\s*)CSRF_TOKEN=([^;]+)/)?.[1];
    if (!org || !csrf) return { ok: false, status: 0, json: null, error: 'not a logged-in Zoho CRM page' };
    const headers: Record<string, string> = { 'X-ZCSRF-TOKEN': 'crmcsrfparam=' + csrf, 'X-CRM-ORG': org };
    let body: BodyInit | undefined;
    if (req.file) {
      const bin = atob(req.file.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const fd = new FormData();
      fd.append('file', new Blob([bytes], { type: req.file.mime }), req.file.name);
      body = fd;
    } else if (req.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(req.body);
    }
    const r = await fetch('/crm/v2.2/' + req.path, { method: req.method, headers, credentials: 'include', body });
    const text = r.status === 204 ? '' : await r.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { ok: r.ok, status: r.status, json };
  } catch (e) {
    return { ok: false, status: 0, json: null, error: (e as Error).message };
  }
}

/** The transport for a Zoho tab. */
export const tabTransport = (tabId: number): ZohoCall => async (req) => {
  const r = await runInTab(tabId, inPage, [req]);
  if (!r.ok) {
    const msg = r.error ?? ((r.json as { message?: string } | null)?.message || `Zoho ${r.status}`);
    throw new Error(msg);
  }
  return r.json;
};

export interface ZohoTask {
  id: string;
  /** Task number (record Name). */
  name: string;
  email: string;
  vat: string;
  ownerId?: string;
  ownerName?: string;
  accountName?: string;
  /** "Does the customer use an electronic scale?" answered yes on the task. */
  scale?: boolean;
}

const first = (j: unknown): Record<string, unknown> => ((j as { data?: Record<string, unknown>[] } | null)?.data?.[0] ?? {});
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));

export class Zoho {
  constructor(private call: ZohoCall) {}

  async task(id: string): Promise<ZohoTask> {
    const d = first(await this.call({ method: 'GET', path: `Data_Collection/${id}` }));
    const owner = d.Owner as { id?: string; name?: string } | undefined;
    const acct = d.Account_Name as { name?: string } | undefined;
    return {
      id, name: str(d.Name), email: str(d.Super_admin_email).trim(), vat: str(d.Company_s_Tax_Number).trim(),
      ownerId: owner?.id, ownerName: owner?.name, accountName: acct?.name,
      scale: /^\s*(yes|نعم)/i.test(str(d.Does_the_customer_use_an_electronic_scale)),
    };
  }

  async notes(id: string): Promise<NoteLike[]> {
    const j = await this.call({ method: 'GET', path: `Data_Collection/${id}/Notes?fields=Note_Title,Note_Content,Created_Time&per_page=100` });
    return ((j as { data?: NoteLike[] } | null)?.data ?? []);
  }

  /** Posts a note; returns its id. */
  async addNote(id: string, title: string, content: string): Promise<string> {
    const j = await this.call({ method: 'POST', path: `Data_Collection/${id}/Notes`, body: { data: [{ Note_Title: title, Note_Content: content }] } });
    const d = first(j) as { code?: string; details?: { id?: string }; message?: string };
    if (d.code !== 'SUCCESS' || !d.details?.id) throw new Error(d.message || 'note not created');
    return d.details.id;
  }

  /** Attaches a file to a note (Zoho allows 5 per note). */
  async attach(noteId: string, file: ZohoFile): Promise<void> {
    const d = first(await this.call({ method: 'POST', path: `Notes/${noteId}/Attachments`, file })) as { code?: string; message?: string };
    if (d.code !== 'SUCCESS') throw new Error(d.message || `attachment ${file.name} failed`);
  }

  async setTaxNumber(id: string, vat: string): Promise<void> {
    await this.call({ method: 'PUT', path: `Data_Collection/${id}`, body: { data: [{ Company_s_Tax_Number: vat }] } });
  }

  /** `crm[user#id#zuid]crm` mention of a user, or `@name`. */
  async mention(userId: string, name = ''): Promise<string> {
    try {
      const j = await this.call({ method: 'GET', path: `users/${userId}` }) as { users?: { zuid?: string }[] };
      const zuid = j?.users?.[0]?.zuid;
      if (zuid) return `crm[user#${userId}#${zuid}]crm`;
    } catch { /* fall back to the name */ }
    return name ? '@' + name : '';
  }
}

export const MAX_NOTE_ATTACHMENTS = 5;
