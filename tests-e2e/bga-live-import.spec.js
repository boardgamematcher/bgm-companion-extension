import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { stageUnpackedChrome } from '../scripts/package-chrome.mjs';
import {
  LIVE_USER_AGENT,
  REPO_ROOT,
  checkBgaLivePrereqs,
  cloneProfileToTempDir,
  getExtensionId,
  hasBgaSessionCookies,
  launchDistChromeWithProfile,
  waitForBgaImportJob,
} from './helpers/bga-live.js';

const prereqs = checkBgaLivePrereqs(REPO_ROOT);

test.skip(!prereqs.ready, prereqs.reason);

async function fetchBgmJson(context, bgmBaseUrl, apiPath) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await context.request.get(`${bgmBaseUrl}${apiPath}`, {
      headers: { 'User-Agent': LIVE_USER_AGENT },
    });
    if (res.status() === 429 && attempt < 3) {
      const retryAfterSec = Number(res.headers()['retry-after'] || 0);
      const waitMs = Math.min(
        10_000,
        Math.max(2_000, retryAfterSec * 1000 || 2_500 * (attempt + 1))
      );
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    return { status: res.status(), ok: res.ok(), data: res.ok() ? await res.json() : null };
  }
}

async function resetBgaPlaysForTestUser(context, bgmBaseUrl, username, { force = false } = {}) {
  const playsRes = await fetchBgmJson(context, bgmBaseUrl, '/api/plays/?limit=100');
  expect(playsRes.status, 'GET /api/plays/ should succeed for signed-in test user').toBe(200);
  const allPlays = Array.isArray(playsRes.data?.plays) ? playsRes.data.plays : [];
  const bgaPlays = allPlays.filter((p) =>
    /board\s*game\s*arena/i.test(p.digital_platform_name || '')
  );
  const nonBgaCount = allPlays.length - bgaPlays.length;

  if (bgaPlays.length === 0) {
    return { deletedCount: 0, nonBgaCount };
  }

  if (!force && (bgaPlays.length > 50 || nonBgaCount > 20)) {
    throw new Error(
      `Refusing to auto-reset ${bgaPlays.length} BGA plays (${nonBgaCount} non-BGA plays) on a non-dedicated account. Set BGM_LIVE_RESET_FORCE=1 to override.`
    );
  }

  const resetPage = await context.newPage();
  try {
    await resetPage.goto(`${bgmBaseUrl}/u/${encodeURIComponent(username)}?tab=diary`, {
      waitUntil: 'domcontentloaded',
    });
    const statuses = await resetPage.evaluate(
      async (playIds) => {
        const csrfRes = await fetch('/api/csrf', { credentials: 'include', cache: 'no-store' });
        const { csrftoken } = await csrfRes.json();
        const out = [];
        for (const id of playIds) {
          const res = await fetch(`/api/plays/${id}`, {
            method: 'DELETE',
            credentials: 'include',
            headers: { 'X-CSRFToken': csrftoken },
          });
          out.push({ id, status: res.status });
        }
        return out;
      },
      bgaPlays.map((p) => p.id)
    );

    for (const { id, status } of statuses) {
      expect(status, `DELETE /api/plays/${id} should not 403 or fail`).toBe(200);
    }
  } finally {
    await resetPage.close();
  }

  return { deletedCount: bgaPlays.length, nonBgaCount };
}

test('BGA double import E2E via dist/chrome 1-click flow (1st import -> diary -> 2nd import 0 new / 0 dup / 0 403)', async () => {
  test.setTimeout(120_000);

  const { config } = prereqs;
  if (!fs.existsSync(path.join(config.distChromeDir, 'manifest.json'))) {
    stageUnpackedChrome(config.distChromeDir);
  }

  const tempProfileDir = await cloneProfileToTempDir(config.profileDir);
  const context = await launchDistChromeWithProfile(config.distChromeDir, tempProfileDir, {
    headful: config.headful,
  });

  const forbiddenResponses = [];
  const popupErrors = [];

  context.on('response', (res) => {
    if (res.status() === 403) {
      forbiddenResponses.push({
        status: res.status(),
        url: res.url(),
        cfMitigated: res.headers()['cf-mitigated'] || null,
      });
    }
  });

  try {
    const { id: extensionId, worker } = await getExtensionId(context);
    expect(extensionId).toMatch(/^[a-p]{32}$/);

    // Verify both live sessions are still valid before running the E2E flow.
    const meRes = await fetchBgmJson(context, config.bgmBaseUrl, '/api/me');
    expect(
      meRes.status,
      `BGM session expired or blocked (HTTP ${meRes.status}). Re-run: npm run test:e2e:bga-live:auth`
    ).toBe(200);
    const username = meRes.data?.username;
    expect(username).toBeTruthy();
    if (config.expectedUsername) {
      expect(username).toBe(config.expectedUsername);
    }

    const bgaSession = await hasBgaSessionCookies(context);
    expect(
      bgaSession.authenticated,
      'BGA session cookies missing or expired. Re-run: npm run test:e2e:bga-live:auth'
    ).toBe(true);

    let baselineNonBgaCount = 0;
    if (config.resetBgaPlays) {
      const resetInfo = await resetBgaPlaysForTestUser(context, config.bgmBaseUrl, username, {
        force: config.resetForce,
      });
      baselineNonBgaCount = resetInfo.nonBgaCount;
    } else {
      const playsRes = await fetchBgmJson(context, config.bgmBaseUrl, '/api/plays/?limit=100');
      expect(playsRes.status).toBe(200);
      baselineNonBgaCount = Array.isArray(playsRes.data?.plays) ? playsRes.data.plays.length : 0;
    }

    // Clear persisted extension import state so Run 1 starts cleanly.
    await worker.evaluate(async () => {
      await chrome.storage.local.remove('bgmImportJobs');
    });

    // 1. Open popup from dist/chrome/ and navigate to Panel 4 (Import).
    const popup = await context.newPage();
    popup.on('pageerror', (e) => popupErrors.push(e.message));
    await popup.setViewportSize({ width: 380, height: 600 });
    await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);

    await expect(popup.locator('#user-avatar')).toBeVisible({ timeout: 10_000 });
    await popup.click('#bn-extract');
    await expect(popup.locator('#tab-extract')).toHaveClass(/active/);
    await expect(popup.locator('#import-bga-hero-btn')).toBeVisible();
    await expect(popup.locator('#import-bga-hero-btn')).toBeEnabled();

    // 2. Trigger 1st BGA import via 1-click CTA (BGM-1551).
    const run1Start = Date.now();
    await popup.click('#import-bga-hero-btn');

    const job1 = await waitForBgaImportJob(worker, { minUpdatedAt: run1Start, timeoutMs: 45_000 });
    expect(
      job1.status,
      `1st BGA import failed (${job1.errorCode || 'UNKNOWN'}): ${job1.errorMessage || ''}`
    ).toBe('done');
    expect(job1.errorMessage || '').not.toMatch(/\b403\b/);
    expect(
      job1.imported,
      '1st BGA import must create at least 1 play (ensure BGA test account has 1-2 finished games)'
    ).toBeGreaterThanOrEqual(1);
    expect(job1.duplicates).toBe(0);

    const bgaStatus = popup.locator('[data-import-platform="bga"] .imp-status');
    await expect(bgaStatus).toHaveClass(/imp-status--done/, { timeout: 5_000 });
    await expect(bgaStatus).toContainText(String(job1.imported));

    // 3. Open /u/<test-user>?tab=diary via the popup diary link and verify imported plays appear.
    const diaryLink = popup.locator('#import-bgm-diary-link');
    await expect(diaryLink).toBeVisible();
    const [diaryPage] = await Promise.all([
      context.waitForEvent('page', { timeout: 15_000 }),
      diaryLink.click(),
    ]);
    await diaryPage.waitForLoadState('domcontentloaded');
    await expect(diaryPage).toHaveURL(new RegExp(`/u/${encodeURIComponent(username)}\\?tab=diary`));

    const diaryArticles = diaryPage.locator('main article');
    await expect(diaryArticles.first()).toBeVisible({ timeout: 10_000 });
    const diaryCountAfter1 = await diaryArticles.count();
    expect(diaryCountAfter1).toBeGreaterThanOrEqual(job1.imported);
    await expect(diaryPage.locator('main')).toContainText(/Board Game Arena/i);

    for (const game of job1.importedGames || []) {
      if (game?.name) {
        await expect(diaryPage.locator('main')).toContainText(game.name);
      }
    }

    const playsAfter1Res = await fetchBgmJson(context, config.bgmBaseUrl, '/api/plays/?limit=100');
    expect(playsAfter1Res.status).toBe(200);
    const playsAfter1 = playsAfter1Res.data?.plays || [];
    expect(playsAfter1.length).toBe(baselineNonBgaCount + job1.imported);

    // 4. Immediately trigger 2nd BGA import and assert 0 new plays, 0 duplicates added, 0 403s.
    await popup.bringToFront();
    await expect(popup.locator('#import-bga-hero-btn')).toBeEnabled({ timeout: 5_000 });
    const run2Start = Math.max(Date.now(), (job1.updatedAt || 0) + 1);
    await popup.click('#import-bga-hero-btn');

    const job2 = await waitForBgaImportJob(worker, { minUpdatedAt: run2Start, timeoutMs: 45_000 });
    expect(
      job2.status,
      `2nd BGA import failed (${job2.errorCode || 'UNKNOWN'}): ${job2.errorMessage || ''}`
    ).toBe('done');
    expect(job2.errorMessage || '').not.toMatch(/\b403\b/);
    expect(job2.imported).toBe(0);
    expect(job2.duplicates).toBeGreaterThanOrEqual(job1.imported);

    await expect(bgaStatus).toHaveClass(/imp-status--done/, { timeout: 5_000 });
    await expect(bgaStatus).toContainText(/up to date|à jour|aktuell|al día|aggiornato/i);

    await diaryPage.reload({ waitUntil: 'domcontentloaded' });
    const diaryCountAfter2 = await diaryPage.locator('main article').count();
    expect(diaryCountAfter2).toBe(diaryCountAfter1);

    const playsAfter2Res = await fetchBgmJson(context, config.bgmBaseUrl, '/api/plays/?limit=100');
    expect(playsAfter2Res.status).toBe(200);
    const playsAfter2 = playsAfter2Res.data?.plays || [];
    expect(playsAfter2.map((p) => p.id)).toEqual(playsAfter1.map((p) => p.id));

    expect(
      forbiddenResponses,
      `Unexpected HTTP 403 responses: ${JSON.stringify(forbiddenResponses)}`
    ).toEqual([]);
    expect(popupErrors, `Uncaught popup errors: ${popupErrors.join('\n')}`).toEqual([]);
  } finally {
    await context.close();
    await fsp.rm(tempProfileDir, { recursive: true, force: true });
  }
});
