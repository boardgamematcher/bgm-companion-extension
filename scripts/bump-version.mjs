#!/usr/bin/env node
/**
 * Syncs the extension semver (X.Y.Z) across manifest.json, package.json,
 * package-lock.json, and the #settings-version fallback in src/popup/popup.html.
 *
 * Usage:
 *   npm run version:bump -- 1.1.3
 *   node scripts/bump-version.mjs 1.1.3
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = join(__dirname, '..');

export function bumpVersion(nextVersion, { rootDir = DEFAULT_ROOT } = {}) {
  if (!/^\d+\.\d+\.\d+$/.test(String(nextVersion || ''))) {
    throw new Error(`Invalid semver "${nextVersion}". Expected X.Y.Z.`);
  }

  const updated = [];

  for (const rel of ['manifest.json', 'package.json']) {
    const file = join(rootDir, rel);
    const data = JSON.parse(readFileSync(file, 'utf8'));
    data.version = nextVersion;
    writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    updated.push(rel);
  }

  const lockFile = join(rootDir, 'package-lock.json');
  if (existsSync(lockFile)) {
    const lock = JSON.parse(readFileSync(lockFile, 'utf8'));
    lock.version = nextVersion;
    if (lock.packages?.['']) {
      lock.packages[''].version = nextVersion;
    }
    writeFileSync(lockFile, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
    updated.push('package-lock.json');
  }

  const popupFile = join(rootDir, 'src/popup/popup.html');
  if (existsSync(popupFile)) {
    const html = readFileSync(popupFile, 'utf8');
    const replaced = html.replace(
      /(id="settings-version"[^>]*>\s*)v\d+\.\d+\.\d+(\s*<)/,
      `$1v${nextVersion}$2`
    );
    if (replaced !== html) {
      writeFileSync(popupFile, replaced, 'utf8');
      updated.push('src/popup/popup.html');
    }
  }

  return updated;
}

const isCli =
  process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isCli) {
  const args = process.argv.slice(2);
  const rootIdx = args.indexOf('--root');
  const rootDir = rootIdx >= 0 && args[rootIdx + 1] ? resolve(args[rootIdx + 1]) : DEFAULT_ROOT;
  const nextVersion = args.find((a, idx) => !a.startsWith('--') && idx !== rootIdx + 1);
  if (!nextVersion) {
    console.error('Usage: node scripts/bump-version.mjs <X.Y.Z> [--root <dir>]');
    process.exit(1);
  }
  const files = bumpVersion(nextVersion, { rootDir });
  console.log(`Bumped version to ${nextVersion} in: ${files.join(', ')}`);
}
