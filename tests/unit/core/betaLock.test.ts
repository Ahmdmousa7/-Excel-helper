import { describe, it, expect } from 'vitest';
import { pbkdf2Sync } from 'node:crypto';
import { hashPin, checkPin, waitMs, MAX_TRIES, LOCKOUT_MS, BETA_TOOLS } from '../../../utils/core/betaLock';
import { BETA_LOCK } from '../../../utils/core/betaLockConfig';

const cfg = (pin: string) => {
  const salt = 'test-salt'; const iterations = 1000;
  return { salt, iterations, hash: pbkdf2Sync(pin, salt, iterations, 32, 'sha256').toString('hex') };
};

describe('beta lock', () => {
  it('locks the three Rewaa Helper tools only', () => {
    expect([...BETA_TOOLS]).toEqual([40, 41, 42]);
  });

  it('the browser hash equals the one npm run set-beta-pin writes (Node PBKDF2)', async () => {
    const c = cfg('482913');
    expect(await hashPin('482913', c)).toBe(c.hash);
  });

  it('only the right 6-digit PIN opens it', async () => {
    const c = cfg('123456');
    expect(await checkPin('123456', c)).toBe(true);
    expect(await checkPin('123457', c)).toBe(false);
    expect(await checkPin('12345', c)).toBe(false);
    expect(await checkPin('12345a', c)).toBe(false);
  });

  it('the shipped config holds a hash, never a PIN', () => {
    expect(BETA_LOCK.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(BETA_LOCK.salt).toMatch(/^[0-9a-f]{32}$/);
    expect(BETA_LOCK.iterations).toBeGreaterThanOrEqual(100_000);
  });

  it(`after ${MAX_TRIES} wrong tries it waits a minute`, () => {
    expect(waitMs(MAX_TRIES - 1, 1000, 1000)).toBe(0);
    expect(waitMs(MAX_TRIES, 1000, 1000)).toBe(LOCKOUT_MS);
    expect(waitMs(MAX_TRIES, 1000, 1000 + LOCKOUT_MS)).toBe(0);
  });
});
