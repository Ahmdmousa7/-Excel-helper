/**
 * Beta lock for the Rewaa Helper tools (the maintainer's request, 2026-12-21).
 *
 * A curtain, not security: the site is public and has no server, so anyone
 * who reads the code can get past it. Only a slow hash of the PIN ships
 * (PBKDF2-SHA256), never the PIN; set it with `npm run set-beta-pin`.
 * Nothing behind the lock holds client data or keys.
 */
import { BETA_LOCK } from './betaLockConfig';

/** Auto Import, What the tool learned, Behavior monitor. */
export const BETA_TOOLS: ReadonlySet<number> = new Set([40, 41, 42]);
export const PIN_LENGTH = 6;
export const MAX_TRIES = 5;
export const LOCKOUT_MS = 60_000;

export interface BetaLockConfig { salt: string; iterations: number; hash: string }

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

/** PBKDF2-SHA256, 32 bytes, hex — the same as Node's `pbkdf2Sync(pin, salt, iterations, 32, 'sha256')`. */
export async function hashPin(pin: string, cfg: Pick<BetaLockConfig, 'salt' | 'iterations'>, subtle: SubtleCrypto = globalThis.crypto.subtle): Promise<string> {
  const enc = new TextEncoder();
  const key = await subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(cfg.salt), iterations: cfg.iterations }, key, 256);
  return hex(bits);
}

export async function checkPin(pin: string, cfg: BetaLockConfig = BETA_LOCK): Promise<boolean> {
  if (!new RegExp(`^\\d{${PIN_LENGTH}}$`).test(pin)) return false;
  return (await hashPin(pin, cfg)) === cfg.hash;
}

/** After MAX_TRIES wrong PINs in a row, wait LOCKOUT_MS from the last one. */
export function waitMs(fails: number, lastFailAt: number, now: number): number {
  return fails >= MAX_TRIES ? Math.max(0, lastFailAt + LOCKOUT_MS - now) : 0;
}
