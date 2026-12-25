#!/usr/bin/env node
/**
 * Validates Chrome Web Store submission constraints and builds a clean .zip
 * archive (or unpacked dist/chrome/ directory) containing only runtime extension files.
 *
 * Usage:
 *   node scripts/package-chrome.mjs --check     # validate only (CI-safe)
 *   node scripts/package-chrome.mjs --unpacked  # validate + stage dist/chrome/ only
 *   node scripts/package-chrome.mjs             # validate + stage dist/chrome/ + build dist/bgm-companion-chrome-v<version>.zip
 */

import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHROME_TARGET,
  DEFAULT_ROOT,
  buildTargetZip,
  stageUnpackedTarget,
  validateTarget,
} from './package-lib.mjs';

export function stageUnpackedChrome(outDir = join(DEFAULT_ROOT, 'dist', 'chrome')) {
  return stageUnpackedTarget(CHROME_TARGET, outDir, { rootDir: DEFAULT_ROOT }).outDir;
}

const isCli =
  process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isCli) {
  const checkOnly = process.argv.includes('--check');
  const unpackedOnly = process.argv.includes('--unpacked');
  const { manifest, errors } = validateTarget(CHROME_TARGET, { rootDir: DEFAULT_ROOT });

  if (errors.length > 0) {
    console.error('Chrome Web Store pre-flight checks failed:');
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }

  console.log(`Chrome Web Store pre-flight checks passed (v${manifest.version}).`);

  if (unpackedOnly) {
    const outDir = stageUnpackedChrome();
    console.log(`Staged unpacked Chrome extension at ${outDir}`);
  } else if (!checkOnly) {
    const { stagedDir, zipPath, size } = buildTargetZip(CHROME_TARGET, { rootDir: DEFAULT_ROOT });
    console.log(`Staged unpacked Chrome extension at ${stagedDir}`);
    console.log(`Built ${zipPath} (${(size / 1024).toFixed(1)} KB)`);
  }
}
