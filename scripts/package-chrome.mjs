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

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  rmSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const MAX_NAME_LEN = 45;
const MAX_DESC_LEN = 132;
const MAX_ZIP_BYTES = 10 * 1024 * 1024; // 10 MB

const RUNTIME_ENTRIES = [
  'manifest.json',
  '_locales',
  'icons',
  'patterns',
  'src',
  'LICENSE',
  'PRIVACY.md',
];

const EXCLUDE_GLOBS = ['*.svg', '*.map', '**/.DS_Store'];

function validate() {
  const errors = [];

  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

  if (manifest.manifest_version !== 3) {
    errors.push(`manifest_version must be 3 (got ${manifest.manifest_version})`);
  }

  if (manifest.version !== pkg.version) {
    errors.push(
      `Version mismatch: manifest.json (${manifest.version}) !== package.json (${pkg.version})`
    );
  }

  if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    errors.push(`manifest.json version "${manifest.version}" is not valid semver (X.Y.Z)`);
  }

  // Ensure no <all_urls> in content_scripts
  for (const cs of manifest.content_scripts ?? []) {
    if (cs.matches?.includes('<all_urls>')) {
      errors.push(
        `content_scripts entry (${(cs.js ?? []).join(', ')}) uses <all_urls>; scope to explicit domains`
      );
    }
  }

  // Validate all locales against CWS limits and en baseline
  const localesDir = join(ROOT, '_locales');
  const locales = readdirSync(localesDir).filter((d) =>
    statSync(join(localesDir, d)).isDirectory()
  );
  const enMessages = JSON.parse(readFileSync(join(localesDir, 'en', 'messages.json'), 'utf8'));
  const enKeys = Object.keys(enMessages);

  for (const loc of locales) {
    const file = join(localesDir, loc, 'messages.json');
    const messages = JSON.parse(readFileSync(file, 'utf8'));

    const name = messages.extName?.message ?? '';
    const desc = messages.extDescription?.message ?? '';

    if (!name || name.length > MAX_NAME_LEN) {
      errors.push(`_locales/${loc}: extName length ${name.length} must be 1..${MAX_NAME_LEN}`);
    }
    if (!desc || desc.length > MAX_DESC_LEN) {
      errors.push(
        `_locales/${loc}: extDescription length ${desc.length} must be 1..${MAX_DESC_LEN}`
      );
    }

    const missing = enKeys.filter((k) => !messages[k]);
    if (missing.length > 0) {
      errors.push(`_locales/${loc}: missing ${missing.length} key(s): ${missing.join(', ')}`);
    }

    const empty = Object.entries(messages)
      .filter(([, v]) => !v?.message || !v.message.trim())
      .map(([k]) => k);
    if (empty.length > 0) {
      errors.push(`_locales/${loc}: empty message(s): ${empty.join(', ')}`);
    }
  }

  for (const entry of RUNTIME_ENTRIES) {
    if (!existsSync(join(ROOT, entry))) {
      errors.push(`Missing runtime entry: ${entry}`);
    }
  }

  return { manifest, errors };
}

function isExcludedEntry(srcPath) {
  const lower = srcPath.toLowerCase();
  return lower.endsWith('.svg') || lower.endsWith('.map') || lower.endsWith('.ds_store');
}

export function stageUnpackedChrome(outDir = join(ROOT, 'dist', 'chrome')) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  for (const entry of RUNTIME_ENTRIES) {
    cpSync(join(ROOT, entry), join(outDir, entry), {
      recursive: true,
      filter: (src) => !isExcludedEntry(src),
    });
  }
  return outDir;
}

function buildZip(version) {
  const distDir = join(ROOT, 'dist');
  mkdirSync(distDir, { recursive: true });
  const zipName = `bgm-companion-chrome-v${version}.zip`;
  const zipPath = join(distDir, zipName);
  if (existsSync(zipPath)) rmSync(zipPath);

  const args = ['-r', '-q', zipPath, ...RUNTIME_ENTRIES];
  for (const pat of EXCLUDE_GLOBS) {
    args.push('-x', pat);
  }
  execFileSync('zip', args, { cwd: ROOT, stdio: 'inherit' });

  const size = statSync(zipPath).size;
  if (size > MAX_ZIP_BYTES) {
    throw new Error(`Archive ${zipName} is ${size} bytes, exceeding ${MAX_ZIP_BYTES} byte limit`);
  }

  console.log(`Built ${zipPath} (${(size / 1024).toFixed(1)} KB)`);
}

const isCli =
  process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isCli) {
  const checkOnly = process.argv.includes('--check');
  const unpackedOnly = process.argv.includes('--unpacked');
  const { manifest, errors } = validate();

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
    const outDir = stageUnpackedChrome();
    console.log(`Staged unpacked Chrome extension at ${outDir}`);
    buildZip(manifest.version);
  }
}
