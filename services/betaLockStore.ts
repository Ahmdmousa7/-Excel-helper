/**
 * Where the beta unlock is remembered: localStorage with "remember me",
 * sessionStorage (this tab) without. The stored value is the PIN's hash, so a
 * new PIN locks every device again. Wrong tries are counted per tab.
 */
import { BETA_LOCK } from '../utils/core/betaLockConfig';

export const UNLOCK_KEY = 'rewaa-helper:beta-unlock';
const FAILS_KEY = 'rewaa-helper:beta-fails';

const read = (s: Storage, k: string) => { try { return s.getItem(k); } catch { return null; } };

export function isBetaUnlocked(): boolean {
  return read(localStorage, UNLOCK_KEY) === BETA_LOCK.hash || read(sessionStorage, UNLOCK_KEY) === BETA_LOCK.hash;
}

export function rememberUnlock(remember: boolean): void {
  try {
    (remember ? localStorage : sessionStorage).setItem(UNLOCK_KEY, BETA_LOCK.hash);
    sessionStorage.removeItem(FAILS_KEY);
  } catch { /* storage off: unlocked for this page only */ }
}

export function relockBeta(): void {
  try { localStorage.removeItem(UNLOCK_KEY); sessionStorage.removeItem(UNLOCK_KEY); } catch { /* nothing stored */ }
}

export function readFails(): { fails: number; at: number } {
  try {
    const v = JSON.parse(read(sessionStorage, FAILS_KEY) ?? '{}') as { fails?: unknown; at?: unknown };
    return { fails: Number(v.fails) || 0, at: Number(v.at) || 0 };
  } catch { return { fails: 0, at: 0 }; }
}

export function noteFail(now = Date.now()): { fails: number; at: number } {
  const next = { fails: readFails().fails + 1, at: now };
  try { sessionStorage.setItem(FAILS_KEY, JSON.stringify(next)); } catch { /* counted in memory by the caller */ }
  return next;
}
