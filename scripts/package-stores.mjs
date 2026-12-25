#!/usr/bin/env node
/**
 * Cross-browser pre-flight validator & packager for Chrome Web Store,
 * Microsoft Edge Add-ons, and Mozilla Firefox AMO.
 *
 * Usage:
 *   node scripts/package-stores.mjs --target all --check
 *   node scripts/package-stores.mjs --target edge
 *   node scripts/package-stores.mjs --target firefox --unpacked
 *   node scripts/package-stores.mjs --target all
 */

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {
  DEFAULT_ROOT,
  TARGETS,
  buildTargetZip,
  stageUnpackedTarget,
  validateTarget,
} from './package-lib.mjs';

function getArgValue(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
}

function parseTargetArg(args) {
  const raw = getArgValue(args, '--target') || 'all';
  if (raw === 'all') return TARGETS;
  if (TARGETS.includes(raw)) return [raw];
  throw new Error(`Invalid --target "${raw}". Expected one of: ${TARGETS.join(', ')}, all`);
}

function main() {
  const args = process.argv.slice(2);
  const targets = parseTargetArg(args);
  const checkOnly = args.includes('--check');
  const unpackedOnly = args.includes('--unpacked');
  const outDirArg = getArgValue(args, '--out-dir');

  let hasErrors = false;
  for (const target of targets) {
    const { manifest, errors } = validateTarget(target, { rootDir: DEFAULT_ROOT });
    if (errors.length > 0) {
      hasErrors = true;
      console.error(`[${target}] pre-flight checks failed:`);
      for (const err of errors) console.error(`  - ${err}`);
      continue;
    }
    console.log(`[${target}] pre-flight checks passed (v${manifest.version}).`);

    if (unpackedOnly) {
      const { outDir } = stageUnpackedTarget(target, outDirArg || undefined, {
        rootDir: DEFAULT_ROOT,
      });
      console.log(`[${target}] staged unpacked build at ${outDir}`);
    } else if (!checkOnly) {
      const { stagedDir, zipPath, size } = buildTargetZip(target, { rootDir: DEFAULT_ROOT });
      console.log(`[${target}] staged unpacked build at ${stagedDir}`);
      console.log(`[${target}] built ${zipPath} (${(size / 1024).toFixed(1)} KB)`);
    }
  }

  if (hasErrors) {
    process.exit(1);
  }
}

const isCli =
  process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (isCli) {
  main();
}
