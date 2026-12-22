/**
 * Connect to the merchant's account from the open Zoho task (phases 5 and 6):
 * the task → the backdoor link (from its notes, or a new one from the admin
 * site, noted on the task) → login → settings → the account's products.
 */
import type { AccountProduct } from '../../utils/core/upload';
import { findBackdoorLink, linkInfo } from '../../utils/core/backdoor';
import { arStamp } from '../../utils/core/upload';
import { adminToken, getPlatformClientId, setPlatformClientId, detectPlatformClientId, type ZohoTaskTab } from './chromeBridge';
import { Zoho, tabTransport, type ZohoTask } from './zoho';
import { loginWithLink, publicClientId, adminBacklink, Platform, type Variant, type Location } from './platform';
import { locationCodes } from '../../utils/core/branches';

export type ConnStep = 'task' | 'link' | 'login' | 'settings' | 'products';
export type Dot = 'wait' | 'run' | 'done' | 'error';

export interface Conn {
  task: ZohoTask;
  zoho: Zoho;
  platform: Platform;
  platformVat: string;
  taxCode: string;
  /** Branch codes (the import template's `<branch> Quantity`), the main branch first. */
  branches: string[];
  /** Branch names, same order (to match a column named after a branch). */
  branchNames: string[];
  locations: Location[];
  /** Categories in the account (null: could not be read). */
  categories: number | null;
  products: AccountProduct[];
  variants: Variant[];
}

/** Thrown when the platform's Cognito client id is not set yet. */
export class NeedClientId extends Error { constructor() { super('need-client-id'); } }

export interface ConnectText {
  noEmail: string;
  /** The reason no link was found, then what to do. */
  noLink: (problem: 'other-email' | 'expired' | 'capital-email' | 'none', dry: boolean) => string;
}

export async function connectAccount(tab: ZohoTaskTab, opts: { dry: boolean; text: ConnectText; onStep: (k: ConnStep, d: Dot) => void; /** A login link the user pasted (used before the task's notes). */ link?: string }): Promise<Conn> {
  let step: ConnStep = 'task';
  const go = (k: ConnStep) => { opts.onStep(step, 'done'); step = k; opts.onStep(k, 'run'); };
  opts.onStep('task', 'run');
  try {
    const zoho = new Zoho(tabTransport(tab.tabId));
    const task = await zoho.task(tab.recordId);
    if (!task.email) throw new Error(opts.text.noEmail);
    go('link');
    const notes = await zoho.notes(task.id);
    const found = findBackdoorLink(notes, task.email);
    let link = opts.link?.trim() || found.found?.link;
    if (!link) {
      // A dry run changes nothing — not even the admin site's backdoor access.
      if (opts.dry) throw new Error(opts.text.noLink(found.problem, true));
      const admin = await adminToken().catch(() => null);
      if (!admin) throw new Error(opts.text.noLink(found.problem, false));
      link = await adminBacklink(task.email, admin);
      const exp = linkInfo(link)?.exp;
      await zoho.addNote(task.id, `🔑 رابط الدخول (Backdoor)${exp ? ` – صالح حتى ${arStamp(new Date(exp))}` : ''}`, link);
    }
    go('login');
    let cid = await getPlatformClientId();
    // Not set yet: the platform's public login page, else an open logged-in platform tab.
    if (!cid) { cid = (await publicClientId()) || (await detectPlatformClientId()); if (cid) await setPlatformClientId(cid); }
    if (!cid) throw new NeedClientId();
    const platform = await loginWithLink(link, task.email, cid);
    go('settings');
    const [platformVat, cfg, locations, cats] = await Promise.all([
      platform.vatNumber(), platform.taxConfig(), platform.locations().catch(() => [] as Location[]),
      platform.categories().catch(() => null),
    ]);
    // The template names a branch by its code (Rewaa's MIMS import tool uses the stock location's code).
    const active = locations.filter((l) => l.isActive !== false);
    const branches = locationCodes(active);
    const branchNames = branches.map((c) => String(active.find((l) => String(l.code ?? '').trim() === c || String(l.name ?? '').trim() === c)?.name ?? c));
    go('products');
    const variants = await platform.allVariants();
    const products: AccountProduct[] = variants.map((v) => ({ id: v.id, sku: v.sku ?? '', name: [v.productName, v.name && v.name !== v.productName ? v.name : ''].filter(Boolean).join(' | '), barcode: v.barcode, price: v.retailPrice ?? null, taxType: v.taxType, altNames: [v.productName ?? '', v.name ?? ''].filter(Boolean) }));
    opts.onStep('products', 'done');
    return { task, zoho, platform, platformVat, taxCode: String(cfg.value.tax?.code ?? ''), branches, branchNames, locations, categories: cats ? cats.length : null, products, variants };
  } catch (e) {
    opts.onStep(step, 'error');
    throw e;
  }
}
