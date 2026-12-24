#!/usr/bin/env node
/**
 * Single pre-release QA gate for BoardGameMatcher Companion (BGM-1630).
 *
 * Runs static checks, unit tests, CWS compliance, unpacked Chrome staging,
 * full Playwright E2E suite (including live specs when local profile exists),
 * and live visual overlays smoke, then prints a GO / NO-GO summary.
 *
 * Usage:
 *   npm run qa:release             # Full gate (static + unit + E2E + live overlays)
 *   npm run qa:release -- --no-live # CI / offline mode (skips live overlays)
 */

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkBgaLivePrereqs } from '../tests-e2e/helpers/bga-live.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const args = process.argv.slice(2);
const skipLive = args.includes('--no-live') || Boolean(process.env.CI);
const livePrereqs = checkBgaLivePrereqs(ROOT);

const STEPS = [
  { name: 'Lint & design tokens', cmd: 'npm', cmdArgs: ['run', 'lint'] },
  { name: 'Prettier format check', cmd: 'npm', cmdArgs: ['run', 'format:check'] },
  { name: 'Unit tests (Jest)', cmd: 'npm', cmdArgs: ['test'] },
  { name: 'Supported sites docs parity', cmd: 'npm', cmdArgs: ['run', 'docs:sites:check'] },
  { name: 'Manifest matches parity', cmd: 'npm', cmdArgs: ['run', 'manifest:check'] },
  { name: 'ProfileEngine SHA-256 parity', cmd: 'npm', cmdArgs: ['run', 'sync:check'] },
  { name: 'Chrome Web Store pre-flight', cmd: 'npm', cmdArgs: ['run', 'cws:check'] },
  {
    name: 'Stage unpacked dist/chrome/',
    cmd: 'node',
    cmdArgs: ['scripts/package-chrome.mjs', '--unpacked'],
  },
  { name: 'Playwright E2E suite', cmd: 'npm', cmdArgs: ['run', 'test:e2e'] },
  {
    name: 'Live overlays visual smoke + HTML report',
    cmd: 'node',
    cmdArgs: ['scripts/qa-live-overlays.mjs'],
    skip: skipLive,
    skipReason: 'Skipped (--no-live or CI)',
  },
];

const results = [];

console.log('=== BGM Companion — Pre-Release QA Gate ===');
console.log(
  `Live session profile: ${livePrereqs.ready ? 'READY (live BGA/Shop E2E active)' : `NOT CONFIGURED (${livePrereqs.reason})`}`
);
console.log('');

for (const step of STEPS) {
  if (step.skip) {
    results.push({ name: step.name, status: 'SKIP', ms: 0, detail: step.skipReason });
    console.log(`⏭️  SKIP  ${step.name} — ${step.skipReason}`);
    continue;
  }

  console.log(`\n▶ ${step.name}...`);
  const start = Date.now();
  const proc = spawnSync(step.cmd, step.cmdArgs, {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
  });
  const ms = Date.now() - start;

  if (proc.status === 0) {
    results.push({ name: step.name, status: 'PASS', ms, detail: 'ok' });
  } else {
    results.push({
      name: step.name,
      status: 'FAIL',
      ms,
      detail: `exit code ${proc.status ?? 'unknown'}`,
    });
  }
}

const passed = results.filter((r) => r.status === 'PASS').length;
const failed = results.filter((r) => r.status === 'FAIL').length;
const skipped = results.filter((r) => r.status === 'SKIP').length;
const verdict = failed === 0 ? 'GO ✅' : 'NO-GO ❌';

console.log('\n=== Pre-Release QA Summary ===');
console.log(`Verdict: ${verdict} (${passed} PASS · ${failed} FAIL · ${skipped} SKIP)`);
for (const r of results) {
  const icon = r.status === 'PASS' ? '✅' : r.status === 'SKIP' ? '⏭️' : '❌';
  console.log(`  ${icon} ${r.name} (${(r.ms / 1000).toFixed(1)}s)${r.detail !== 'ok' ? ` — ${r.detail}` : ''}`);
}
console.log('');

if (failed > 0) {
  process.exit(1);
}
