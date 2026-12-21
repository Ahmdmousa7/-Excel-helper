#!/usr/bin/env node
/**
 * Sets the beta lock PIN (see utils/core/betaLock.ts). Writes only a salted
 * PBKDF2 hash to utils/core/betaLockConfig.ts — the PIN itself is never saved.
 *
 *   npm run set-beta-pin            # asks for the PIN (not echoed)
 *   npm run set-beta-pin -- 123456  # non-interactive (it stays in shell history)
 */
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../utils/core/betaLockConfig.ts', import.meta.url));
const ITERATIONS = 210000;

async function ask(question) {
  process.stdout.write(question);
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    const chunks = []; for await (const c of stdin) chunks.push(c);
    return Buffer.concat(chunks).toString().trim();
  }
  stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
  return new Promise((resolve) => {
    let v = '';
    stdin.on('data', (ch) => {
      if (ch === '\r' || ch === '\n') { stdin.setRawMode(false); stdin.pause(); process.stdout.write('\n'); resolve(v); }
      else if (ch === '\u0003') process.exit(1);
      else if (ch === '\u007f' || ch === '\b') v = v.slice(0, -1);
      else { v += ch; process.stdout.write('*'); }
    });
  });
}

const pin = process.argv[2] ?? await ask('Beta PIN (6 digits): ');
if (!/^\d{6}$/.test(pin)) { console.error('The PIN must be exactly 6 digits.'); process.exit(1); }
if (process.argv[2] === undefined) {
  const again = await ask('Again: ');
  if (again !== pin) { console.error('The two entries differ — nothing changed.'); process.exit(1); }
}
const salt = randomBytes(16).toString('hex');
const hash = pbkdf2Sync(pin, salt, ITERATIONS, 32, 'sha256').toString('hex');
writeFileSync(OUT, `// Written by \`npm run set-beta-pin\` — only a hash of the PIN, never the PIN.
import type { BetaLockConfig } from './betaLock';

export const BETA_LOCK: BetaLockConfig = { salt: '${salt}', iterations: ${ITERATIONS}, hash: '${hash}' };
`);
console.log('Beta PIN set. Rebuild the site and the extension (npm run build, npm run build:extension).');
