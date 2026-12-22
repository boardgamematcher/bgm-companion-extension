#!/usr/bin/env node
/**
 * Layer 2 Live Production QA Smoke Suite for BoardGameMatcher Companion.
 *
 * Loads the real MV3 extension in headless Chromium (--headless=new) with a
 * standard Linux Chrome User-Agent and hits live https://boardgamematcher.com
 * with ZERO network mocks. Catches real-world breakages that mocked E2E tests
 * cannot see: Cloudflare WAF challenges on /api/*, CORS/cookie/CSRF regressions,
 * broken public Companion pages, and live shop badge injection failures.
 *
 * Usage:
 *   # Public checks (WAF/API reachability, /companion pages, live shop badges):
 *   node scripts/qa-live-smoke.mjs
 *
 *   # Full authenticated checks (adds login, /api/me 200, CSRF write, BGA 3->3 dedup):
 *   BGM_QA_EMAIL=... BGM_QA_PASSWORD=... node scripts/qa-live-smoke.mjs [--markdown-out report.md]
 */

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const BGM_BASE = (process.env.BGM_BASE_URL || 'https://boardgamematcher.com').replace(/\/+$/, '');
const QA_EMAIL = process.env.BGM_QA_EMAIL || '';
const QA_PASSWORD = process.env.BGM_QA_PASSWORD || '';
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const results = [];

async function runCheck(name, fn) {
  const start = Date.now();
  try {
    const detail = await fn();
    results.push({ name, status: 'PASS', ms: Date.now() - start, detail: detail || 'ok' });
  } catch (err) {
    results.push({
      name,
      status: 'FAIL',
      ms: Date.now() - start,
      detail: err?.message?.split('\n')[0] || String(err),
    });
  }
}

function formatMarkdown(rows) {
  const passed = rows.filter((r) => r.status === 'PASS').length;
  const failed = rows.filter((r) => r.status === 'FAIL').length;
  const skipped = rows.filter((r) => r.status === 'SKIP').length;
  const lines = [
    `## Companion Live QA Smoke Report (${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC)`,
    '',
    `**Target:** \`${BGM_BASE}\` · **Summary:** ${passed} PASS · ${failed} FAIL · ${skipped} SKIP`,
    '',
    '| Check | Status | Time | Detail |',
    '| --- | --- | ---: | --- |',
  ];
  for (const r of rows) {
    const icon = r.status === 'PASS' ? '✅ PASS' : r.status === 'SKIP' ? '⏭️ SKIP' : '❌ FAIL';
    lines.push(`| ${r.name} | ${icon} | ${r.ms}ms | ${String(r.detail).replace(/\|/g, '\\|')} |`);
  }
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const mdIdx = args.indexOf('--markdown-out');
  const mdOut = mdIdx >= 0 ? args[mdIdx + 1] : null;

  const ctx = await chromium.launchPersistentContext('', {
    headless: false,
    userAgent: USER_AGENT,
    locale: 'en-US',
    viewport: { width: 1280, height: 800 },
    args: [
      `--disable-extensions-except=${ROOT}`,
      `--load-extension=${ROOT}`,
      `--user-agent=${USER_AGENT}`,
      '--headless=new',
    ],
  });

  try {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = sw.url().split('/')[2];

    // 1. Public Cloudflare WAF & /api/me reachability from extension popup
    await runCheck('Extension popup → GET /api/me bypasses Cloudflare WAF', async () => {
      const popup = await ctx.newPage();
      const pageErrors = [];
      let meRes = null;
      popup.on('pageerror', (e) => pageErrors.push(e.message));
      popup.on('response', (res) => {
        if (res.url() === `${BGM_BASE}/api/me`) {
          meRes = {
            status: res.status(),
            cfMitigated: res.headers()['cf-mitigated'] || 'none',
          };
        }
      });
      await popup.goto(`chrome-extension://${extId}/src/popup/popup.html`);
      await popup.waitForTimeout(2500);
      await popup.close();

      if (pageErrors.length > 0) throw new Error(`Uncaught popup error: ${pageErrors[0]}`);
      if (!meRes) throw new Error('Popup never requested /api/me');
      if (meRes.cfMitigated !== 'none' || meRes.status === 403) {
        throw new Error(`Blocked by Cloudflare WAF: HTTP ${meRes.status} (cf-mitigated=${meRes.cfMitigated})`);
      }
      if (meRes.status !== 401 && meRes.status !== 200) {
        throw new Error(`Unexpected /api/me status: HTTP ${meRes.status}`);
      }
      return `HTTP ${meRes.status}, cf-mitigated=${meRes.cfMitigated}, 0 pageerrors`;
    });

    // 2. Public Companion landing page & Help Center guide (en + fr)
    await runCheck('Public /companion & /help/import-bga-plays (en + fr)', async () => {
      const paths = ['/companion', '/fr/companion', '/help/import-bga-plays', '/fr/help/import-bga-plays'];
      const statuses = [];
      // Exercise document navigation in Chromium, isolated from the extension's API checks.
      const monitor = await ctx.browser().newContext({ userAgent: `${USER_AGENT} BGM-E2E-Monitor` });
      try {
        const page = await monitor.newPage();
        for (const path of paths) {
          const url = BGM_BASE + path;
          let res = await page.goto(url, { waitUntil: 'commit' });
          if (!res) throw new Error(`${path} returned no document`);
          // A managed challenge may reload the document automatically. Only accept
          // a fresh main-frame response for the same URL, never the challenge page.
          if (res.headers()['cf-mitigated'] === 'challenge') {
            const challenge = res;
            res = await page.waitForResponse(
              (r) => r.url() === url && r.request().isNavigationRequest() && r.frame() === page.mainFrame(),
              { timeout: 15000 }
            ).catch((err) => {
              if (err.name !== 'TimeoutError') throw err;
              return challenge;
            });
          }
          const headers = res.headers();
          if (res.status() !== 200 || headers['cf-mitigated']) {
            throw new Error(
              `${path} returned HTTP ${res.status()} (cf-mitigated=${headers['cf-mitigated'] || 'none'}, cf-ray=${headers['cf-ray'] || 'none'})`
            );
          }
          await res.finished();
          await page.locator('h1').first().waitFor({ state: 'visible', timeout: 5000 });
          statuses.push(`${path}=${res.status()}`);
        }
      } finally {
        await monitor.close();
      }
      return statuses.join(', ');
    });

    // 3. Live end-to-end shop badge injection (Ludiprix -> real BGM /api/games/search)
    await runCheck('Live shop badge injection (Ludiprix → real BGM search)', async () => {
      const page = await ctx.newPage();
      await page.goto('https://ludiprix.fr/item/search/?tags=2', {
        waitUntil: 'networkidle',
        timeout: 25000,
      });
      await page.locator('.bgm-cat-badge, .bgm-cat-inline').first().waitFor({
        state: 'attached',
        timeout: 20000,
      });
      const count = await page.locator('.bgm-cat-badge, .bgm-cat-inline').count();
      await page.close();
      if (count < 1) throw new Error('Expected at least 1 injected BGM badge on Ludiprix');
      return `${count} real BGM badges injected`;
    });

    // 4-6. Authenticated production checks (when QA credentials are provided)
    if (!QA_EMAIL || !QA_PASSWORD) {
      results.push({
        name: 'Authenticated checks (login, CSRF write, BGA 3→3 dedup)',
        status: 'SKIP',
        ms: 0,
        detail: 'Set BGM_QA_EMAIL and BGM_QA_PASSWORD to enable authenticated smoke tests',
      });
    } else {
      await runCheck('QA account login → popup /api/me 200 + avatar', async () => {
        const loginPage = await ctx.newPage();
        await loginPage.goto(`${BGM_BASE}/auth/login`, { waitUntil: 'domcontentloaded', timeout: 25000 });
        await loginPage.fill('input[name="email"], input[type="email"]', QA_EMAIL);
        await loginPage.fill('input[name="password"], input[type="password"]', QA_PASSWORD);
        await Promise.all([
          loginPage.waitForNavigation({ timeout: 20000 }).catch(() => {}),
          loginPage.click('button[type="submit"]'),
        ]);
        await loginPage.waitForTimeout(1500);
        await loginPage.close();

        const popup = await ctx.newPage();
        const consoleErrors = [];
        let meStatus = null;
        popup.on('console', (m) => {
          if (m.type() === 'error') consoleErrors.push(m.text());
        });
        popup.on('response', (res) => {
          if (res.url() === `${BGM_BASE}/api/me`) meStatus = res.status();
        });
        await popup.goto(`chrome-extension://${extId}/src/popup/popup.html`);
        await popup.locator('#user-avatar').waitFor({ state: 'visible', timeout: 10000 });
        await popup.close();

        if (meStatus !== 200) throw new Error(`Expected /api/me 200, got ${meStatus}`);
        if (consoleErrors.length > 0) throw new Error(`Console errors: ${consoleErrors[0]}`);
        return `HTTP 200, avatar visible, 0 console errors`;
      });

      await runCheck('CSRF write roundtrip (wanttoplay toggle via BgmClient)', async () => {
        const res = await sw.evaluate(async () => {
          const searchRes = await BgmClient.request('/api/games/search?q=Wingspan&limit=1');
          if (!searchRes.ok) return { ok: false, step: 'search', status: searchRes.status };
          const data = await searchRes.json();
          const gameId = data?.games?.[0]?.id;
          if (!gameId) return { ok: false, step: 'search', status: 'no_game' };
          const addRes = await BgmClient.request(`/api/collections/${gameId}/wanttoplay`, {
            method: 'POST',
          });
          const delRes = await BgmClient.request(`/api/collections/${gameId}/wanttoplay`, {
            method: 'DELETE',
          });
          return { ok: addRes.ok && delRes.ok, addStatus: addRes.status, delStatus: delRes.status };
        });
        if (!res.ok) throw new Error(`CSRF roundtrip failed: ${JSON.stringify(res)}`);
        return `POST ${res.addStatus}, DELETE ${res.delStatus}`;
      });

      await runCheck('BGA repeat import dedup (3 → 3 via POST /api/plays/bga/batch)', async () => {
        const samplePlays = [
          { bgg_id: 266192, gameName: 'Wingspan', played_at: '2026-01-10', player_count: 2, outcome: 'win', bga_table_id: 999900001 },
          { bgg_id: 266192, gameName: 'Wingspan', played_at: '2026-01-10', player_count: 2, outcome: 'loss', bga_table_id: 999900002 },
          { bgg_id: 266192, gameName: 'Wingspan', played_at: '2026-01-11', player_count: 3, outcome: 'win', bga_table_id: 999900003 },
        ];
        const run1 = await sw.evaluate(
          (plays) => BgmClient.postPlays(plays, 'board-game-arena'),
          samplePlays
        );
        const run2 = await sw.evaluate(
          (plays) => BgmClient.postPlays(plays, 'board-game-arena'),
          samplePlays
        );
        if (!run1.success || !run2.success) {
          throw new Error(`Batch failed: run1=${JSON.stringify(run1.errors)} run2=${JSON.stringify(run2.errors)}`);
        }
        if (run2.posted.length !== 0 || run2.duplicates !== 3) {
          throw new Error(`Expected run2 posted=0 duplicates=3, got posted=${run2.posted.length} duplicates=${run2.duplicates}`);
        }
        return `run1: +${run1.posted.length} (${run1.duplicates} dup) · run2: +${run2.posted.length} (${run2.duplicates} dup)`;
      });
    }
  } finally {
    await ctx.close();
  }

  const md = formatMarkdown(results);
  if (mdOut) writeFileSync(mdOut, md, 'utf8');
  console.log(md);

  if (results.some((r) => r.status === 'FAIL')) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
