#!/usr/bin/env node
/**
 * Syncs built-in site profiles (patterns/built-in.json) and the shared
 * ProfileEngine runtime (src/lib/profile-engine.js) from site-profiles,
 * and enforces SHA-256 parity via scripts/sync-checksums.json.
 *
 * Usage:
 *   node scripts/sync-profiles.mjs             # sync from local sibling site-profiles (or GitHub raw)
 *   node scripts/sync-profiles.mjs --remote    # sync directly from boardgamematcher/site-profiles main
 *   node scripts/sync-profiles.mjs --check     # verify SHA-256 parity (CI gate)
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(__dirname, '..');
const RAW_BASE_URL = (
  process.env.SITE_PROFILES_RAW_BASE_URL ||
  'https://raw.githubusercontent.com/boardgamematcher/site-profiles/main'
).replace(/\/+$/, '');
const CHECKSUMS_REL = 'scripts/sync-checksums.json';
const RETRYABLE_HTTP_STATUSES = new Set([408, 429]);

const SYNC_TARGETS = [
  {
    srcRel: 'profiles.json',
    destRel: 'patterns/built-in.json',
    remoteUrl: `${RAW_BASE_URL}/profiles.json`,
  },
  {
    srcRel: 'runtime/profile-engine.js',
    destRel: 'src/lib/profile-engine.js',
    remoteUrl: `${RAW_BASE_URL}/runtime/profile-engine.js`,
  },
];

function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

function getArgValue(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
}

function findLocalUpstreamDir(repoRoot, explicitDir) {
  if (explicitDir) {
    const abs = resolve(explicitDir);
    return existsSync(abs) ? abs : null;
  }
  if (process.env.SITE_PROFILES_DIR) {
    const abs = resolve(process.env.SITE_PROFILES_DIR);
    if (existsSync(abs)) return abs;
  }
  const candidates = [
    resolve(repoRoot, '../site-profiles'),
    resolve(repoRoot, '../../site-profiles'),
  ];
  return (
    candidates.find(
      (dir) =>
        existsSync(join(dir, 'profiles.json')) && existsSync(join(dir, 'runtime/profile-engine.js'))
    ) || null
  );
}

function isRetryableStatus(status) {
  return RETRYABLE_HTTP_STATUSES.has(status) || status >= 500;
}

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function fetchBuffer(url, { maxAttempts = 4, baseDelayMs = 500 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let res;
    try {
      res = await fetch(url, { cache: 'no-store' });
    } catch (err) {
      lastError = err;
      if (attempt === maxAttempts) {
        throw lastError;
      }
      console.warn(
        `Transient fetch error for ${url} (attempt ${attempt}/${maxAttempts}): ${err.message || err}, retrying...`
      );
      await sleep(baseDelayMs * 2 ** (attempt - 1));
      continue;
    }

    if (res.ok) {
      return Buffer.from(await res.arrayBuffer());
    }

    lastError = new Error(`HTTP ${res.status} fetching ${url}`);
    if (!isRetryableStatus(res.status) || attempt === maxAttempts) {
      throw lastError;
    }
    console.warn(
      `Transient HTTP ${res.status} fetching ${url} (attempt ${attempt}/${maxAttempts}), retrying...`
    );
    await sleep(baseDelayMs * 2 ** (attempt - 1));
  }
  throw lastError;
}

async function readUpstreamBuffer(target, { fromDir, remote }) {
  if (!remote && fromDir) {
    const srcPath = join(fromDir, target.srcRel);
    if (!existsSync(srcPath)) {
      throw new Error(`Missing upstream file: ${srcPath}`);
    }
    return readFileSync(srcPath);
  }
  return fetchBuffer(target.remoteUrl);
}

async function loadTargetBuffers({ fromDir, remote }) {
  const results = [];
  for (const target of SYNC_TARGETS) {
    const buf = await readUpstreamBuffer(target, { fromDir, remote });
    results.push({ ...target, buf, hash: sha256(buf) });
  }
  return results;
}

function validateSyncedPayload(destRel, buf) {
  const text = buf.toString('utf8');
  if (destRel === 'patterns/built-in.json') {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed?.profiles) || parsed.profiles.length === 0) {
      throw new Error('Invalid profiles.json payload: expected non-empty profiles array');
    }
  } else if (destRel === 'src/lib/profile-engine.js') {
    if (!text.includes('ProfileEngine')) {
      throw new Error('Invalid profile-engine.js payload: missing ProfileEngine export');
    }
  }
}

async function syncFiles({ repoRoot, fromDir, remote }) {
  const loaded = await loadTargetBuffers({ fromDir, remote });
  const checksumFiles = {};

  for (const { destRel, buf, hash } of loaded) {
    validateSyncedPayload(destRel, buf);
    const destPath = join(repoRoot, destRel);
    mkdirSync(dirname(destPath), { recursive: true });
    writeFileSync(destPath, buf);
    checksumFiles[destRel] = hash;
  }

  const checksumPath = join(repoRoot, CHECKSUMS_REL);
  mkdirSync(dirname(checksumPath), { recursive: true });
  const manifest = {
    source: 'boardgamematcher/site-profiles',
    files: checksumFiles,
  };
  writeFileSync(checksumPath, JSON.stringify(manifest, null, 2) + '\n');
  const originLabel = !remote && fromDir ? fromDir : RAW_BASE_URL;
  console.log(`Synced ${SYNC_TARGETS.length} files from ${originLabel}.`);
}

async function checkFiles({ repoRoot, fromDir, remote, noUpstream }) {
  const errors = [];
  const checksumPath = join(repoRoot, CHECKSUMS_REL);

  let recorded = null;
  if (!existsSync(checksumPath)) {
    errors.push(`Missing ${CHECKSUMS_REL}. Run \`npm run sync-profiles\`.`);
  } else {
    try {
      recorded = JSON.parse(readFileSync(checksumPath, 'utf8'));
    } catch (e) {
      errors.push(`Invalid JSON in ${CHECKSUMS_REL}: ${e.message}`);
    }
  }

  for (const target of SYNC_TARGETS) {
    const destPath = join(repoRoot, target.destRel);
    if (!existsSync(destPath)) {
      errors.push(`Missing synced file ${target.destRel}.`);
      continue;
    }

    const actualBuf = readFileSync(destPath);
    const actualHash = sha256(actualBuf);
    const expectedHash = recorded?.files?.[target.destRel];

    if (!expectedHash) {
      errors.push(`Missing SHA-256 entry for ${target.destRel} in ${CHECKSUMS_REL}.`);
    } else if (actualHash !== expectedHash) {
      errors.push(
        `${target.destRel} SHA-256 mismatch vs ${CHECKSUMS_REL} (${actualHash.slice(0, 12)} !== ${expectedHash.slice(0, 12)}).`
      );
    }

    if (!noUpstream && (remote || fromDir)) {
      try {
        const upstreamBuf = await readUpstreamBuffer(target, { fromDir, remote });
        const upstreamHash = sha256(upstreamBuf);
        if (actualHash !== upstreamHash) {
          const sourceLabel = remote ? target.remoteUrl : `site-profiles/${target.srcRel}`;
          errors.push(
            `${target.destRel} SHA-256 does not match ${sourceLabel} (${actualHash.slice(0, 12)} !== ${upstreamHash.slice(0, 12)}).`
          );
        }
      } catch (e) {
        errors.push(`Failed to read upstream ${target.srcRel}: ${e.message}`);
      }
    }
  }

  if (errors.length > 0) {
    console.error('sync:check failed:');
    for (const err of errors) console.error(`  - ${err}`);
    console.error('Run `npm run sync-profiles` to re-sync from site-profiles.');
    process.exit(1);
  }

  console.log(
    'SHA-256 parity check passed for patterns/built-in.json and src/lib/profile-engine.js.'
  );
}

async function main() {
  const args = process.argv.slice(2);
  const isCheck = args.includes('--check');
  const remote = args.includes('--remote');
  const noUpstream = args.includes('--no-upstream');
  const repoRoot = resolve(getArgValue(args, '--root') || DEFAULT_ROOT);
  const explicitDir = getArgValue(args, '--from-dir');
  const fromDir = noUpstream ? null : findLocalUpstreamDir(repoRoot, explicitDir);

  if (explicitDir && !fromDir && !remote && !noUpstream) {
    console.error(`Specified --from-dir does not exist: ${explicitDir}`);
    process.exit(1);
  }

  if (isCheck) {
    await checkFiles({ repoRoot, fromDir, remote, noUpstream });
    return;
  }

  await syncFiles({ repoRoot, fromDir, remote });
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
