#!/usr/bin/env node
/**
 * Live visual smoke for Companion shop overlays & catalog badges (BGM-1629).
 *
 * Loads dist/chrome/ in Chromium (reusing the persisted QA profile when available),
 * visits flagship live pages, verifies Shadow DOM injection + 0 BGM 403s + 0 pageerrors,
 * and writes a self-contained HTML screenshot report into ~/cloud/BoardGameMatcher/Documents/QA/.
 *
 * Usage:
 *   node scripts/qa-live-overlays.mjs [--out /path/to/report.html]
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stageUnpackedChrome } from './package-chrome.mjs';
import {
  REPO_ROOT,
  cloneProfileToTempDir,
  getBgaLiveConfig,
  getExtensionId,
  hasPersistentChromiumProfile,
  launchDistChromeWithProfile,
} from '../tests-e2e/helpers/bga-live.js';

const TARGETS = [
  {
    id: 'ludiprix-catalog',
    name: 'Ludiprix — Catalog badges',
    url: 'https://ludiprix.fr/item/search/?tags=2',
    selector: '.bgm-cat-badge, .bgm-cat-inline',
    timeoutMs: 20_000,
  },
  {
    id: 'ludiprix-product',
    name: 'Ludiprix — Product overlay (Hamlet)',
    url: 'https://ludiprix.fr/item/show/55129/hamlet',
    selector: '#bgm-overlay',
    timeoutMs: 20_000,
  },
  {
    id: 'bga-gamepanel',
    name: 'BGA — Game panel overlay (Wingspan)',
    url: 'https://en.boardgamearena.com/gamepanel?game=wingspan',
    selector: '#bgm-overlay',
    timeoutMs: 20_000,
  },
];

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function defaultReportPath() {
  const dateStr = new Date().toISOString().slice(0, 10);
  return path.join(
    os.homedir(),
    'cloud',
    'BoardGameMatcher',
    'Documents',
    'QA',
    `${dateStr}-companion-overlays-smoke.html`
  );
}

function renderHtmlReport(rows, { generatedAt, bgmBaseUrl }) {
  const passCount = rows.filter((r) => r.status === 'PASS').length;
  const failCount = rows.filter((r) => r.status === 'FAIL').length;

  const cards = rows
    .map((r) => {
      const badgeColor = r.status === 'PASS' ? '#16a34a' : '#dc2626';
      const imgHtml = r.screenshotBase64
        ? `<img src="data:image/png;base64,${r.screenshotBase64}" alt="${escapeHtml(r.name)}" style="width:100%;border-radius:8px;border:1px solid #334155;margin-top:12px;" />`
        : '';
      return `
      <section style="background:#1e293b;border:1px solid #334155;border-radius:12px;padding:16px;margin-bottom:20px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
          <div>
            <h2 style="margin:0;font-size:18px;color:#f8fafc;">${escapeHtml(r.name)}</h2>
            <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener" style="color:#93c5fd;font-size:13px;">${escapeHtml(r.url)}</a>
          </div>
          <span style="background:${badgeColor};color:#fff;font-weight:700;padding:4px 10px;border-radius:999px;font-size:12px;">
            ${r.status} · ${r.ms}ms
          </span>
        </div>
        <p style="margin:10px 0 0;color:#cbd5e1;font-size:13px;">${escapeHtml(r.detail)}</p>
        ${imgHtml}
      </section>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>BGM Companion — Live Overlays Smoke (${escapeHtml(generatedAt)})</title>
</head>
<body style="font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#e2e8f0;max-width:1100px;margin:0 auto;padding:24px;">
  <header style="margin-bottom:24px;">
    <h1 style="margin:0 0 6px;font-size:24px;">BGM Companion — Live Overlays & Badges Smoke</h1>
    <p style="margin:0;color:#94a3b8;font-size:14px;">
      Generated ${escapeHtml(generatedAt)} · Target ${escapeHtml(bgmBaseUrl)} ·
      <strong style="color:#4ade80;">${passCount} PASS</strong> ·
      <strong style="color:${failCount ? '#f87171' : '#94a3b8'};">${failCount} FAIL</strong>
    </p>
  </header>
  ${cards}
</body>
</html>`;
}

async function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outPath = outIdx >= 0 && args[outIdx + 1] ? path.resolve(args[outIdx + 1]) : defaultReportPath();

  const config = getBgaLiveConfig(REPO_ROOT);
  const distChromeDir = stageUnpackedChrome(config.distChromeDir);

  let tempProfileDir;
  if (hasPersistentChromiumProfile(config.profileDir)) {
    tempProfileDir = await cloneProfileToTempDir(config.profileDir);
  } else {
    tempProfileDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bgm-overlays-smoke-'));
  }

  const context = await launchDistChromeWithProfile(distChromeDir, tempProfileDir, {
    headful: config.headful,
  });

  const rows = [];
  try {
    await getExtensionId(context);

    for (const target of TARGETS) {
      const start = Date.now();
      const page = await context.newPage();
      const pageErrors = [];
      const bgm403s = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      page.on('response', (res) => {
        if (res.status() === 403 && res.url().startsWith(config.bgmBaseUrl)) {
          bgm403s.push(res.url());
        }
      });

      let status = 'PASS';
      let detail = '';
      let screenshotBase64 = '';
      try {
        await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        await page.locator(target.selector).first().waitFor({
          state: 'attached',
          timeout: target.timeoutMs,
        });
        await page.waitForTimeout(1000);
        const count = await page.locator(target.selector).count();
        screenshotBase64 = (await page.screenshot({ fullPage: false })).toString('base64');

        if (count < 1) {
          status = 'FAIL';
          detail = `Expected selector "${target.selector}" to match at least 1 element`;
        } else if (bgm403s.length > 0) {
          status = 'FAIL';
          detail = `BGM HTTP 403 encountered: ${bgm403s.join(', ')}`;
        } else if (pageErrors.length > 0) {
          status = 'FAIL';
          detail = `Uncaught pageerror: ${pageErrors[0]}`;
        } else {
          detail = `${count} matched element(s) for "${target.selector}", 0 BGM 403s, 0 pageerrors`;
        }
      } catch (err) {
        status = 'FAIL';
        detail = err?.message?.split('\n')[0] || String(err);
        try {
          screenshotBase64 = (await page.screenshot({ fullPage: false })).toString('base64');
        } catch {
          // ignore screenshot error on crashed page
        }
      } finally {
        await page.close();
      }

      rows.push({
        id: target.id,
        name: target.name,
        url: target.url,
        status,
        ms: Date.now() - start,
        detail,
        screenshotBase64,
      });
    }
  } finally {
    await context.close();
    await fsp.rm(tempProfileDir, { recursive: true, force: true });
  }

  const generatedAt = new Date().toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
  const html = renderHtmlReport(rows, { generatedAt, bgmBaseUrl: config.bgmBaseUrl });
  await fsp.mkdir(path.dirname(outPath), { recursive: true });
  await fsp.writeFile(outPath, html, 'utf-8');

  console.log('\n=== Companion Live Overlays Visual Smoke ===');
  for (const r of rows) {
    console.log(`  ${r.status === 'PASS' ? '✅' : '❌'} ${r.name} (${r.ms}ms) — ${r.detail}`);
  }
  console.log(`Report saved: ${outPath}\n`);

  if (rows.some((r) => r.status === 'FAIL')) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(2);
});
