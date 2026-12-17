/**
 * Where the behavior log lives: this browser's localStorage (the extension's
 * own storage when it runs as the extension). Nothing is sent anywhere; the
 * user exports a file to share it.
 */
import { useEffect, useState } from 'react';
import { parseBehavior, upsertRun, type BehaviorRun, type BehaviorStore } from '../utils/core/behavior';

export const BEHAVIOR_KEY = 'rewaa-helper:behavior';
const EVENT = 'rewaa-helper:behavior';

export function loadBehavior(): BehaviorStore {
  try { return parseBehavior(localStorage.getItem(BEHAVIOR_KEY)); } catch { return parseBehavior(null); }
}

export function updateBehavior(change: (s: BehaviorStore) => BehaviorStore): BehaviorStore {
  const next = change(loadBehavior());
  try { localStorage.setItem(BEHAVIOR_KEY, JSON.stringify(next)); } catch { /* quota / private mode */ }
  try { window.dispatchEvent(new Event(EVENT)); } catch { /* no window (tests) */ }
  return next;
}

/** Saves one run — unless the user turned the log off. */
export function saveRun(run: BehaviorRun): void {
  if (!loadBehavior().enabled) return;
  updateBehavior((s) => upsertRun(s, run));
}

export function useBehavior(): BehaviorStore {
  const [store, setStore] = useState<BehaviorStore>(loadBehavior);
  useEffect(() => {
    const reload = () => setStore(loadBehavior());
    const onStorage = (e: StorageEvent) => { if (e.key === BEHAVIOR_KEY) reload(); };
    window.addEventListener(EVENT, reload);
    window.addEventListener('storage', onStorage);
    return () => { window.removeEventListener(EVENT, reload); window.removeEventListener('storage', onStorage); };
  }, []);
  return store;
}

/** The extension's version, or "web" on the site. */
export function appVersion(): string {
  try {
    const c = (globalThis as { chrome?: { runtime?: { getManifest?: () => { version: string } } } }).chrome;
    return c?.runtime?.getManifest?.().version ?? 'web';
  } catch { return 'web'; }
}

export function randomId(): string {
  try { return `r-${crypto.randomUUID().slice(0, 8)}`; } catch { return `r-${Math.random().toString(36).slice(2, 10)}`; }
}
