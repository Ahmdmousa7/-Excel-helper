/**
 * Phase 5 — the Rewaa platform API (the endpoints the Account Setup
 * userscript 4.28 uses in its API mode).
 *
 * Login: the backdoor link's code is answered to Cognito (CUSTOM_AUTH,
 * JWT_MAGIC_LINK) → an IdToken sent as Bearer. The token lives in memory
 * only, for this run. The Cognito client id is never in the code: it is read
 * at run time from the platform's public login page (see `publicClientId`)
 * and kept as a setting (see chromeBridge).
 *
 * `fetchImpl` is injectable so tests run without a network.
 */
import { linkCode, linkInfo, parseImportResult, type ImportRejection } from '../../utils/core/backdoor';

export const PLATFORM = 'https://platform.rewaatech.com';
export const ADMIN_API = 'https://admin.platform.rewaatech.com/api/nucleus/admin';
const COGNITO = 'https://cognito-idp.ap-south-1.amazonaws.com/';
export const TAX_S = 'S';
export const TAX_OOS = 'VATEX-SA-OOS';
export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

type Fetch = typeof fetch;
/** The global fetch, called unbound (a fetch stored on an object and called as a method throws "Illegal invocation"). */
const globalFetch: Fetch = (input, init) => fetch(input, init);

/**
 * The platform's Cognito client id, read from its public login page: the app's
 * `main.<hash>.js` holds `userPoolId:"ap-south-1_…",clientId:"…"`. No login,
 * nothing sent. Empty when the page or the pattern is not found.
 */
export async function publicClientId(fetchImpl: Fetch = globalFetch): Promise<string> {
  try {
    // Each request gives up after 10 s, so a slow page never holds up connecting.
    const opts = (): RequestInit => ({ credentials: 'omit', signal: AbortSignal.timeout(10_000) });
    const page = await fetchImpl(`${PLATFORM}/`, opts());
    if (!page.ok) return '';
    const main = (await page.text()).match(/src="\/?(main[.-][\w-]+\.js)"/)?.[1];
    if (!main) return '';
    const js = await fetchImpl(`${PLATFORM}/${main}`, opts());
    if (!js.ok) return '';
    const ids = new Set([...(await js.text()).matchAll(/userPoolId:"ap-south-1_[A-Za-z0-9]+",clientId:"([a-z0-9]{20,32})"/g)].map((m) => m[1]));
    // More than one pool in the bundle: not sure which — leave it to the other ways.
    return ids.size === 1 ? [...ids][0] : '';
  } catch {
    return '';
  }
}

export interface Variant {
  id: number | string;
  productId?: number | string;
  sku?: string;
  productName?: string;
  name?: string;
  productType?: string;
  barcode?: string;
  retailPrice?: number | null;
  taxType?: string;
  createdAt?: string;
  /** Cost per unit (ex. VAT). */
  cost?: number | string | null;
  /** 'purchased' | 'produced'. */
  sourcing?: string;
}

/** One product as GET /products/{id} returns it (the fields phase 6 reads). */
export interface ProductDetail {
  id: number | string;
  name?: string;
  category?: { id?: number | string; name?: string } | null;
  variants?: {
    id: number | string;
    sku?: string;
    sourcing?: string;
    ingredients?: { productSku?: string; productName?: string; quantity?: number; unit?: string }[];
    locations?: { locationId?: number | string; retailPrice?: number | string; tax?: { code?: string; name?: string } | null }[];
  }[];
}

export interface TaxCode { id: number | string; code?: string; rate?: number; name?: string }
export interface Location { id: number | string; name?: string; code?: string; isActive?: boolean }

/** The merchant's branches for one import: how many, and whether prices are the same in all. */
export interface ImportLocations { count: number; samePrices: boolean }

export class PlatformError extends Error {
  constructor(message: string, readonly status = 0) { super(message); }
}

async function readJson(r: Response): Promise<unknown> {
  const t = await r.text();
  if (!t) return null;
  try { return JSON.parse(t); } catch { return t; }
}

const errText = (j: unknown, status: number) => {
  const o = (j ?? {}) as { message?: string; error?: string; __type?: string };
  return o.message || o.error || o.__type || (typeof j === 'string' && j.length < 200 ? j : '') || `HTTP ${status}`;
};

const listOf = <T>(j: unknown): T[] => {
  if (Array.isArray(j)) return j as T[];
  const o = (j ?? {}) as { data?: unknown; result?: unknown };
  if (Array.isArray(o.data)) return o.data as T[];
  if (Array.isArray(o.result)) return o.result as T[];
  return [];
};

/** Logs in with a backdoor link. The link's email must be the task's. */
export async function loginWithLink(link: string, expectedEmail: string, clientId: string, fetchImpl: Fetch = globalFetch): Promise<Platform> {
  if (!clientId) throw new PlatformError('no-client-id');
  const code = linkCode(link);
  const email = linkInfo(link)?.email?.toLowerCase();
  if (!code || !email) throw new PlatformError('bad-link');
  if (email !== expectedEmail.trim().toLowerCase()) throw new PlatformError('email-mismatch');
  const cognito = async (target: string, body: unknown) => {
    const r = await fetchImpl(COGNITO, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': `AWSCognitoIdentityProviderService.${target}` },
      body: JSON.stringify(body),
    });
    const j = await readJson(r);
    if (!r.ok) throw new PlatformError(`login: ${errText(j, r.status)}`, r.status);
    return j as Record<string, unknown>;
  };
  const init = await cognito('InitiateAuth', { AuthFlow: 'CUSTOM_AUTH', ClientId: clientId, AuthParameters: { USERNAME: email } });
  const user = (init.ChallengeParameters as { USERNAME?: string } | undefined)?.USERNAME || email;
  const res = await cognito('RespondToAuthChallenge', {
    ChallengeName: 'CUSTOM_CHALLENGE', ClientId: clientId, Session: init.Session,
    ChallengeResponses: { USERNAME: user, ANSWER: code }, ClientMetadata: { authType: 'JWT_MAGIC_LINK' },
  });
  const token = (res.AuthenticationResult as { IdToken?: string } | undefined)?.IdToken;
  if (!token) throw new PlatformError('login: no token');
  return new Platform(token, fetchImpl);
}

/** A new backdoor link through the admin API (admin token from an open admin tab). */
export async function adminBacklink(email: string, adminToken: string, fetchImpl: Fetch = globalFetch): Promise<string> {
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetchImpl(ADMIN_API + path, {
      method,
      headers: { Authorization: `Bearer ${adminToken}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await readJson(r);
    if (!r.ok) throw new PlatformError(`admin: ${errText(j, r.status)}`, r.status);
    return j as Record<string, unknown>;
  };
  // The platform may store the email with other letter case.
  const found = await call('GET', `/accounts?page=1&limit=10&searchField=email&searchParam=${encodeURIComponent(email)}`);
  const exact = listOf<{ email?: string }>(found).map((a) => a.email ?? '').find((e) => e.toLowerCase() === email.toLowerCase()) ?? email;
  const e = encodeURIComponent(exact);
  for (let i = 0; i < 4; i++) {
    const cfg = await call('GET', `/backlink/${e}/config`) as { isAccessible?: boolean; accessExpiryDate?: string; message?: string };
    if (/not found/i.test(cfg.message ?? '')) throw new PlatformError('admin: account not found');
    if (cfg.isAccessible) break;
    if (i === 3) throw new PlatformError('admin: backdoor access could not be extended');
    // The platform counts the extension from the OLD expiry date (userscript 4.28), so
    // "days since expiry + 30" reopens access for 30 days from today — the user's rule
    // (ADR-0009). Over a year expired, the loop extends again until access is open.
    const expired = cfg.accessExpiryDate ? Math.max(0, Math.ceil((Date.now() - Date.parse(cfg.accessExpiryDate)) / 86_400_000)) : 0;
    await call('POST', `/backlink/${e}/extend`, { extensionDays: Math.min(365, expired + 30) });
  }
  const j = await call('GET', `/backlink/${e}`) as { link?: string };
  const link = j.link ?? '';
  if (!/magic-link-login/.test(link)) throw new PlatformError('admin: no link');
  if (linkInfo(link)?.email?.toLowerCase() !== email.toLowerCase()) throw new PlatformError('email-mismatch');
  return link;
}

export interface ImportProgress { processed: number; expected: number }

export class Platform {
  constructor(private token: string, private fetchImpl: Fetch = globalFetch, private sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {}

  async api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await this.fetchImpl(PLATFORM + path, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const j = await readJson(r);
    if (!r.ok) throw new PlatformError(errText(j, r.status), r.status);
    return j as T;
  }

  // --- Company and tax.
  async vatNumber(): Promise<string> {
    return String((await this.api<{ vatNumber?: string }>('GET', '/api/nucleus/merchants/overview'))?.vatNumber ?? '').trim();
  }
  async setVatNumber(vat: string): Promise<void> {
    await this.api('PATCH', '/api/nucleus/merchants/overview', { vatNumber: vat });
    if ((await this.vatNumber()) !== vat) throw new PlatformError('the VAT number did not save');
  }
  async merchantId(): Promise<string | number> {
    return (await this.api<{ id: string | number }>('GET', '/api/nucleus/merchants')).id;
  }
  async taxConfig(): Promise<{ value: Record<string, unknown> & { taxId?: unknown; tax?: TaxCode } }> {
    const j = await this.api('GET', '/api/pulse/settings/group/tax-configuration/key/tax-configuration?module=tax');
    const row = listOf<{ value: Record<string, unknown> }>(j)[0] ?? (j as { value?: Record<string, unknown> });
    return { value: (row?.value ?? {}) as Record<string, unknown> & { taxId?: unknown; tax?: TaxCode } };
  }
  async taxes(): Promise<TaxCode[]> {
    return listOf<TaxCode>(await this.api('GET', '/api/pulse/tax'));
  }
  static pickTax(taxes: readonly TaxCode[], code: typeof TAX_S | typeof TAX_OOS): TaxCode | undefined {
    return taxes.find((t) => t.code === code) ?? (code === TAX_S ? taxes.find((t) => Number(t.rate) === 15) : undefined);
  }
  /** Sets the account tax; returns false when it was already right. */
  async setTax(target: TaxCode): Promise<boolean> {
    const cfg = await this.taxConfig();
    if (String(cfg.value.taxId) === String(target.id)) return false;
    await this.api('PUT', '/api/pulse/settings/group/tax-configuration/key/tax-configuration', { value: { ...cfg.value, taxId: target.id, tax: target } });
    if (String((await this.taxConfig()).value.taxId) !== String(target.id)) throw new PlatformError('the tax setting did not save');
    return true;
  }
  async locations(): Promise<Location[]> {
    return listOf<Location>(await this.api('GET', '/api/pulse/locations'));
  }

  // --- Products.
  private variantsPath(offset: number, limit: number, since?: Date) {
    const filters = since ? JSON.stringify({ createdAt: [{ value: [since.toISOString(), new Date(Date.now() + 600_000).toISOString()], matchMode: 'between' }] }) : '';
    return `/api/inventory-service/variants/v2?fromDate=&toDate=&search=&scannerCode=&channel=&type=&offset=${offset}&limit=${limit}&sortBy=createdAt&sortDirection=desc&filters=${encodeURIComponent(filters)}`;
  }
  async countVariants(since?: Date): Promise<number> {
    return Number((await this.api<{ meta?: { total?: number } }>('GET', this.variantsPath(0, 1, since)))?.meta?.total ?? 0);
  }
  async allVariants(since?: Date, onPage?: (done: number, total: number) => void): Promise<Variant[]> {
    const total = await this.countVariants(since);
    const out: Variant[] = [];
    const pages = Math.ceil(total / 100);
    for (let p = 0; p < pages; p += 6) {
      const batch = await Promise.all(Array.from({ length: Math.min(6, pages - p) }, (_, k) =>
        this.api<{ data?: Variant[] }>('GET', this.variantsPath((p + k) * 100, 100, since)).then((j) => j?.data ?? [])));
      for (const b of batch) out.push(...b);
      onPage?.(out.length, total);
    }
    return out;
  }
  /** Deletes every product (composites first, two rounds). Throws if any remain. */
  async deleteAll(onProgress?: (deleted: number, total: number) => void): Promise<number> {
    const before = await this.countVariants();
    let deleted = 0;
    for (let round = 0; round < 2; round++) {
      const vs = await this.allVariants();
      if (!vs.length) break;
      const ids = [...new Map(vs.sort((a, b) => (a.productType === 'composite' ? -1 : 0) - (b.productType === 'composite' ? -1 : 0))
        .map((v) => [String(v.productId ?? v.id), v.productId ?? v.id])).values()];
      for (let i = 0; i < ids.length; i += 100) {
        await this.api('DELETE', '/api/inventory-service/products', { ids: ids.slice(i, i + 100) });
        deleted += Math.min(100, ids.length - i);
        onProgress?.(deleted, ids.length);
      }
    }
    for (let i = 0; i < 6; i++) {
      if ((await this.countVariants()) === 0) return before;
      await this.sleep(5000);
    }
    throw new PlatformError('some products were not deleted — upload not started');
  }

  /**
   * Imports one Rewaa template file and waits for the result.
   * Returns the rejected rows from the platform's result file.
   */
  async importFile(bytes: Uint8Array, kind: 'simple' | 'variable' | 'composite', expectRows: number, merchantId: string | number, onProgress?: (p: ImportProgress) => void, locations?: ImportLocations): Promise<{ rejected: ImportRejection[]; resultRows: number }> {
    const name = `import_products${Date.now()}.xlsx`;
    const url = await this.api<string>('POST', '/api/requestImageUploadURL', { type: XLSX_TYPE, name });
    if (typeof url !== 'string' || !/^https:\/\//.test(url)) throw new PlatformError('no upload URL');
    const put = await this.fetchImpl(url, { method: 'PUT', headers: { 'Content-Type': XLSX_TYPE }, body: bytes as BodyInit });
    if (!put.ok) throw new PlatformError(`file upload failed (${put.status})`, put.status);
    // `locationArray: [1]` + `allSelect: true` is the request the Account Setup userscript
    // (4.28) sends in daily use. Branches come from the file itself: one column set per
    // real branch, named from the merchant's locations (see utils/core/output.ts).
    // Confirmed by the maintainer (2026-12-21): userscript uploads to multi-branch
    // merchants land correctly in every branch, so real location ids are not needed.
    // Prices per branch (the file has `<branch> Retail Price` …): the request Rewaa's MIMS
    // import tool sends — `allSelect` / `allSamePrice` off and `locationArray` 1..n, built in
    // MIMS as `Array.from({length: locationCount}, (_, p) => p + 1)`, not real location ids.
    // The server reads each branch from the template's `<code> …` columns.
    // The composite template keeps one price column: its request always says "same prices".
    const samePrice = kind === 'composite' || locations?.samePrices !== false;
    const locationArray = samePrice ? [1] : Array.from({ length: Math.max(1, locations?.count ?? 1) }, (_, i) => i + 1);
    const started = await this.api<{ importStarted?: boolean }>('POST', '/api/inventory-service/products/import?isConfirmed=true', {
      fileName: name, fileType: kind, locationArray, type: kind, allSelect: samePrice, allSamePrice: samePrice,
      forUpdate: true, fromDate: '', toDate: '', search: '', channel: '', lang: 'ar', merchantId,
    });
    if (!started?.importStarted) throw new PlatformError('the import did not start');
    let last = -1; let same = 0;
    for (let i = 0; i < 600; i++) {
      await this.sleep(i < 10 ? 1500 : 3000);
      const p = await this.api<{ processedRows?: number; importResultUrl?: string }>('GET',
        `/api/inventory-service/products/import/progress?fileName=${encodeURIComponent(name)}&merchantId=${encodeURIComponent(String(merchantId))}&type=`);
      const processed = Number(p?.processedRows ?? 0);
      onProgress?.({ processed, expected: expectRows });
      same = processed === last ? same + 1 : 0;
      last = processed;
      if (p?.importResultUrl && (processed >= expectRows || same >= 10)) {
        const r = await this.fetchImpl(p.importResultUrl);
        const csv = await r.text();
        const res = parseImportResult(csv);
        return { rejected: res.rejected, resultRows: res.rows };
      }
      if (same >= 100) throw new PlatformError('the import stopped');
    }
    throw new PlatformError('the import took too long');
  }

  // --- Phase 6: one product at a time (the "new product" form's requests).
  async categories(): Promise<{ id: number | string; name: string }[]> {
    return listOf<{ id: number | string; name: string }>(await this.api('GET', '/api/inventory-service/categories'));
  }
  async createCategory(name: string): Promise<{ id: number | string; name: string }> {
    const j = await this.api<{ data?: { id: number | string; name: string }; id?: number | string }>('POST', '/api/inventory-service/categories', { name });
    const c = j?.data ?? (j as { id: number | string; name: string });
    if (c?.id === undefined) throw new PlatformError('the category was not created');
    return { id: c.id, name: c.name ?? name };
  }
  /** Creates one product; returns its id and its first variant's id. */
  async createProduct(body: Record<string, unknown>): Promise<{ productId: number | string; variantId: number | string }> {
    const j = await this.api<{ data?: { id: number | string; variants?: { id: number | string }[] } }>('POST', '/api/inventory-service/products', body);
    const d = j?.data;
    if (d?.id === undefined || d.variants?.[0]?.id === undefined) throw new PlatformError('the product was not created');
    return { productId: d.id, variantId: d.variants[0].id };
  }
  async product(id: number | string): Promise<ProductDetail> {
    const j = await this.api<{ data?: ProductDetail } & ProductDetail>('GET', `/api/inventory-service/products/${encodeURIComponent(String(id))}`);
    return j?.data ?? j;
  }

  /** Bulk update of existing variants (500 per call). */
  async bulkUpdate(products: readonly (Record<string, unknown> & { productVariantId: Variant['id'] })[]): Promise<{ ok: number; errors: { productVariantId: unknown; error: string }[] }> {
    let ok = 0; const errors: { productVariantId: unknown; error: string }[] = [];
    for (let i = 0; i < products.length; i += 500) {
      const j = await this.api<{ successCount?: number; errors?: { productVariantId: unknown; error: string }[] }>('POST', '/api/inventory-service/bulk-update-variants',
        // Same `locationIds: [1]` as the userscript 4.28's tax update (see importFile).
        { products: products.slice(i, i + 500), locationIds: [1] });
      ok += Number(j?.successCount ?? 0);
      errors.push(...(j?.errors ?? []));
    }
    return { ok, errors };
  }
}
