// Downloads the Duktape 2.7.0 release, checks its SHA-256 and unpacks it to vendor/duktape-2.7.0.
//
//   node scripts/fetch-duktape.mjs
//
// Needs `tar` with xz support on PATH (Git Bash, Windows 10+, macOS and Linux all have one).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DUKTAPE_SHA256, DUKTAPE_VERSION } from './versions.mjs';

const URL =
  `https://github.com/svaarala/duktape/releases/download/v${DUKTAPE_VERSION}/` +
  `duktape-${DUKTAPE_VERSION}.tar.xz`;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = join(ROOT, 'vendor');
const TARBALL = join(VENDOR, `duktape-${DUKTAPE_VERSION}.tar.xz`);
const SRC = join(VENDOR, `duktape-${DUKTAPE_VERSION}`, 'src', 'duktape.c');

if (existsSync(SRC)) {
  console.log(`Duktape ${DUKTAPE_VERSION} already in ${VENDOR}`);
  process.exit(0);
}
mkdirSync(VENDOR, { recursive: true });
if (!existsSync(TARBALL)) {
  console.log(`downloading ${URL}`);
  const res = await fetch(URL);
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  writeFileSync(TARBALL, Buffer.from(await res.arrayBuffer()));
}
const sha = createHash('sha256').update(readFileSync(TARBALL)).digest('hex');
if (sha !== DUKTAPE_SHA256) throw new Error(`checksum mismatch for ${TARBALL}: ${sha}`);
// Relative paths: GNU tar from Git Bash reads "C:\..." as a remote host.
const r = spawnSync('tar', ['-xf', `duktape-${DUKTAPE_VERSION}.tar.xz`], { cwd: VENDOR, stdio: 'inherit' });
if (r.status !== 0) throw new Error('tar failed');
console.log(`unpacked Duktape ${DUKTAPE_VERSION} to ${VENDOR}`);
