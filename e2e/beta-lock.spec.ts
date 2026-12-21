/**
 * The beta PIN on the Rewaa Helper tools (design/beta-lock-prototype.html).
 * Uses Playwright's own `test`, not ./fixtures, which starts every other test
 * unlocked. The right PIN is the maintainer's and is not known here: the hash
 * check itself is covered in tests/unit/core/betaLock.test.ts.
 */
import { test, expect } from '@playwright/test';
import { pbkdf2Sync } from 'node:crypto';
import { AppShell } from './pages/AppShell';
import { BETA_LOCK } from '../utils/core/betaLockConfig';
import { UNLOCK_KEY } from '../services/betaLockStore';

const isRight = (pin: string) => pbkdf2Sync(pin, BETA_LOCK.salt, BETA_LOCK.iterations, 32, 'sha256').toString('hex') === BETA_LOCK.hash;
const WRONG = ['000000', '111111'].find((p) => !isRight(p))!;

test('the three Rewaa Helper tools are locked; a wrong PIN, Escape and Cancel keep them closed', async ({ page }) => {
  const app = new AppShell(page);
  await app.goto();
  for (const id of [40, 41, 42]) await expect(page.getByTestId(`locked-${id}`)).toBeVisible();
  await expect(page.getByTestId('beta-badge')).toBeVisible();
  await expect(page.getByTestId('beta-relock')).toHaveCount(0);

  await page.getByRole('button').filter({ hasText: /Auto Import/ }).first().click();
  await expect(page.getByTestId('beta-lock')).toBeVisible();
  await expect(page.getByTestId('auto-import')).toHaveCount(0);
  await expect(page.getByTestId('beta-open')).toBeDisabled();

  await page.getByTestId('beta-pin').fill(WRONG);
  await page.getByTestId('beta-open').click();
  await expect(page.getByTestId('beta-error')).toContainText(/Wrong PIN|غير صحيح/);
  await expect(page.getByTestId('beta-pin')).toHaveValue('');

  // Tab stays inside the window.
  for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
  expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="beta-lock"]'))).toBe(true);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('beta-lock')).toHaveCount(0);
  await expect(page.getByTestId('auto-import')).toHaveCount(0);

  // The other tools open without a PIN.
  await app.openToolMatching(/Remove Blanks/);
  await expect(page.getByTestId('beta-lock')).toHaveCount(0);
});

test('five wrong PINs in a row: the window waits a minute', async ({ page }) => {
  const app = new AppShell(page);
  await app.goto();
  await page.getByRole('button').filter({ hasText: /Behavior monitor/ }).first().click();
  for (let i = 0; i < 5; i++) {
    await page.getByTestId('beta-pin').fill(WRONG);
    await page.getByTestId('beta-open').click();
    await expect(page.getByTestId('beta-pin')).toHaveValue('');
  }
  await expect(page.getByTestId('beta-error')).toContainText(/wait|انتظر/);
  await expect(page.getByTestId('beta-pin')).toBeDisabled();
});

test('unlocked on this device: no locks, the tools open, and "Lock" closes them again', async ({ page }) => {
  await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [UNLOCK_KEY, BETA_LOCK.hash] as const);
  const app = new AppShell(page);
  await app.goto();
  await expect(page.getByTestId('locked-40')).toHaveCount(0);
  await app.openToolMatching(/Behavior monitor/);
  await expect(page.getByTestId('behavior-tab')).toBeVisible();

  await page.getByTestId('beta-relock').click();
  await expect(page.getByTestId('behavior-tab')).toHaveCount(0);
  await expect(page.getByTestId('locked-42')).toBeVisible();
  expect(await page.evaluate((k) => localStorage.getItem(k), UNLOCK_KEY)).toBeNull();
});

test('a stored unlock from an old PIN does not open the new one', async ({ page }) => {
  await page.addInitScript((k) => localStorage.setItem(k, 'f'.repeat(64)), UNLOCK_KEY);
  const app = new AppShell(page);
  await app.goto();
  await expect(page.getByTestId('locked-40')).toBeVisible();
});
