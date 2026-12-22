/**
 * Phase 5 — what the app needs from Chrome, when it runs as the Rewaa Helper
 * extension (on the GitHub Pages site none of this exists and phase 5 says so).
 *
 *   - the open Zoho task tabs (an AccountSetup DataUpload record);
 *   - running a function inside a tab (Zoho calls use the CRM page's own
 *     session, exactly like the userscript; nothing is stored);
 *   - the admin site's login token, read from an open admin tab, only to get a
 *     new backdoor link (never stored);
 *   - one setting: the platform login client id (kept in the extension's own
 *     storage, never in the code or the public repo).
 *
 * Minimal Chrome typings: only what is used here.
 */

interface ChromeTab { id?: number; url?: string; title?: string; windowId?: number }
interface InjectionResult<T> { result?: T }
interface ChromeApi {
  runtime?: { id?: string; getManifest?(): { version?: string } };
  tabs: {
    query(q: { url?: string | string[] }): Promise<ChromeTab[]>;
    update(id: number, p: { active?: boolean }): Promise<ChromeTab>;
  };
  scripting: {
    executeScript<A extends unknown[], R>(d: { target: { tabId: number }; world?: 'MAIN' | 'ISOLATED'; func: (...a: A) => R; args?: A }): Promise<InjectionResult<Awaited<R>>[]>;
  };
  storage: { local: { get(k: string[]): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> } };
}

const chromeApi = (): ChromeApi | undefined => {
  const c = (globalThis as { chrome?: ChromeApi }).chrome;
  return c?.runtime?.id && c.scripting && c.tabs ? c : undefined;
};

/** True inside the extension (tabs + scripting available). */
export const isExtension = (): boolean => !!chromeApi();

/** The installed extension's version (from its manifest); empty outside the extension. */
export const extensionVersion = (): string => {
  try { return chromeApi()?.runtime?.getManifest?.().version ?? ''; } catch { return ''; }
};

const need = (): ChromeApi => {
  const c = chromeApi();
  if (!c) throw new Error('extension-only');
  return c;
};

export const ZOHO_TASK_RE = /^https:\/\/crm\.zoho\.com\/crm\/org(\d+)\/tab\/CustomModule41\/(\d+)/;

export interface ZohoTaskTab {
  tabId: number;
  recordId: string;
  title: string;
}

/** Open Zoho AccountSetup DataUpload record tabs. */
export async function zohoTaskTabs(): Promise<ZohoTaskTab[]> {
  const tabs = await need().tabs.query({ url: 'https://crm.zoho.com/crm/*' });
  return tabs.flatMap((t) => {
    const m = t.url?.match(ZOHO_TASK_RE);
    return m && t.id !== undefined ? [{ tabId: t.id, recordId: m[2], title: t.title ?? '' }] : [];
  });
}

/** Runs `func(...args)` in the tab's page and returns its result. */
export async function runInTab<A extends unknown[], R>(tabId: number, func: (...a: A) => R, args: A): Promise<Awaited<R>> {
  const [res] = await need().scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args });
  if (!res) throw new Error('the tab did not answer');
  return res.result as Awaited<R>;
}

/** The admin site's login token from an open, logged-in admin tab (not stored). */
export async function adminToken(): Promise<string | null> {
  const tabs = await need().tabs.query({ url: 'https://admin.platform.rewaatech.com/*' });
  for (const t of tabs) {
    if (t.id === undefined) continue;
    const tok = await runInTab(t.id, () => {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) ?? '';
        if (/^CognitoIdentityServiceProvider\..+\.idToken$/.test(k)) return localStorage.getItem(k);
      }
      return null;
    }, []).catch(() => null);
    if (tok) return tok;
  }
  return null;
}

const CLIENT_ID_KEY = 'rewaaPlatformClientId';

export async function getPlatformClientId(): Promise<string> {
  const v = (await need().storage.local.get([CLIENT_ID_KEY]))[CLIENT_ID_KEY];
  return typeof v === 'string' ? v : '';
}

export async function setPlatformClientId(v: string): Promise<void> {
  await need().storage.local.set({ [CLIENT_ID_KEY]: v.trim() });
}

/**
 * The client id from an open, logged-in platform tab: the platform keeps its
 * session under `CognitoIdentityServiceProvider.<clientId>.…`. Empty if none.
 */
export async function detectPlatformClientId(): Promise<string> {
  const tabs = await need().tabs.query({ url: 'https://platform.rewaatech.com/*' });
  for (const t of tabs) {
    if (t.id === undefined) continue;
    const id = await runInTab(t.id, () => {
      for (let i = 0; i < localStorage.length; i++) {
        const m = (localStorage.key(i) ?? '').match(/^CognitoIdentityServiceProvider\.([^.]+)\.LastAuthUser$/);
        if (m) return m[1];
      }
      return '';
    }, []).catch(() => '');
    if (id) return id;
  }
  return '';
}
