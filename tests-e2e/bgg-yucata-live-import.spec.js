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
  hasBggSessionCookies,
  hasYucataSessionCookies,
  launchDistChromeWithProfile,
  waitForImportJob,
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

async function resetPlatformPlays(
  context,
  bgmBaseUrl,
  username,
  platformPattern,
  { force = false } = {}
) {
  const playsRes = await fetchBgmJson(context, bgmBaseUrl, '/api/plays/?limit=100');
  expect(playsRes.status).toBe(200);
  const allPlays = Array.isArray(playsRes.data?.plays) ? playsRes.data.plays : [];
  const targetPlays = allPlays.filter((p) => platformPattern.test(p.digital_platform_name || ''));
  const otherCount = allPlays.length - targetPlays.length;

  if (targetPlays.length === 0) return { deletedCount: 0, otherCount };
  if (!force && (targetPlays.length > 50 || otherCount > 20)) {
    throw new Error(
      `Refusing to auto-reset ${targetPlays.length} plays on a non-dedicated account. Set BGM_LIVE_RESET_FORCE=1 to override.`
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
      targetPlays.map((p) => p.id)
    );

    for (const { id, status } of statuses) {
      expect(status, `DELETE /api/plays/${id} should succeed`).toBe(200);
    }
  } finally {
    await resetPage.close();
  }

  return { deletedCount: targetPlays.length, otherCount };
}

async function runLivePlatformDoubleImport({
  platformId,
  platformNameRegex,
  checkPlatformSession,
  authHint,
  testInfo,
}) {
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
      forbiddenResponses.push({ status: res.status(), url: res.url() });
    }
  });

  try {
    const session = await checkPlatformSession(context);
    if (!session.authenticated) {
      testInfo.skip(
        true,
        `${platformId.toUpperCase()} session not initialized in profile. Run: ${authHint}`
      );
      return;
    }

    const { id: extensionId, worker } = await getExtensionId(context);
    const meRes = await fetchBgmJson(context, config.bgmBaseUrl, '/api/me');
    expect(meRes.status, 'BGM session expired').toBe(200);
    const username = meRes.data?.username;
    expect(username).toBeTruthy();

    let baselineOtherCount = 0;
    if (config.resetBgaPlays) {
      const resetInfo = await resetPlatformPlays(
        context,
        config.bgmBaseUrl,
        username,
        platformNameRegex,
        { force: config.resetForce }
      );
      baselineOtherCount = resetInfo.otherCount;
    } else {
      const playsRes = await fetchBgmJson(context, config.bgmBaseUrl, '/api/plays/?limit=100');
      baselineOtherCount = Array.isArray(playsRes.data?.plays) ? playsRes.data.plays.length : 0;
    }

    await worker.evaluate(async () => {
      await chrome.storage.local.remove('bgmImportJobs');
    });

    const popup = await context.newPage();
    popup.on('pageerror', (e) => popupErrors.push(e.message));
    await popup.setViewportSize({ width: 380, height: 600 });
    await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);

    await expect(popup.locator('#user-avatar')).toBeVisible({ timeout: 10_000 });
    await popup.click('#bn-extract');

    const cta = popup.locator(`[data-import-action="${platformId}"]`);
    await expect(cta).toBeVisible();
    await expect(cta).toBeEnabled();

    // 1st import
    const run1Start = Date.now();
    await cta.click();
    const job1 = await waitForImportJob(worker, platformId, {
      minUpdatedAt: run1Start,
      timeoutMs: 60_000,
    });
    expect(
      job1.status,
      `1st ${platformId} import failed (${job1.errorCode || 'UNKNOWN'}): ${job1.errorMessage || ''}`
    ).toBe('done');
    expect(job1.errorMessage || '').not.toMatch(/\b403\b/);
    expect(job1.imported).toBeGreaterThanOrEqual(1);
    expect(job1.duplicates).toBe(0);

    const playsAfter1Res = await fetchBgmJson(context, config.bgmBaseUrl, '/api/plays/?limit=100');
    expect(playsAfter1Res.status).toBe(200);
    const playsAfter1 = playsAfter1Res.data?.plays || [];
    expect(playsAfter1.length).toBe(baselineOtherCount + job1.imported);

    // Verify BGM diary renders the imported plays
    const diaryPage = await context.newPage();
    await diaryPage.goto(`${config.bgmBaseUrl}/u/${encodeURIComponent(username)}?tab=diary`, {
      waitUntil: 'domcontentloaded',
    });
    const diaryCountAfter1 = await diaryPage.locator('main article').count();
    expect(diaryCountAfter1).toBeGreaterThanOrEqual(job1.imported);

    // 2nd immediate import -> 0 new, 0 duplicate, 0 403
    await popup.bringToFront();
    await expect(cta).toBeEnabled({ timeout: 5_000 });
    const run2Start = Math.max(Date.now(), (job1.updatedAt || 0) + 1);
    await cta.click();
    const job2 = await waitForImportJob(worker, platformId, {
      minUpdatedAt: run2Start,
      timeoutMs: 60_000,
    });
    expect(
      job2.status,
      `2nd ${platformId} import failed (${job2.errorCode || 'UNKNOWN'}): ${job2.errorMessage || ''}`
    ).toBe('done');
    expect(job2.imported).toBe(0);
    expect(job2.duplicates).toBeGreaterThanOrEqual(job1.imported);

    await diaryPage.reload({ waitUntil: 'domcontentloaded' });
    expect(await diaryPage.locator('main article').count()).toBe(diaryCountAfter1);

    const playsAfter2Res = await fetchBgmJson(context, config.bgmBaseUrl, '/api/plays/?limit=100');
    expect(playsAfter2Res.status).toBe(200);
    expect((playsAfter2Res.data?.plays || []).map((p) => p.id)).toEqual(
      playsAfter1.map((p) => p.id)
    );

    expect(forbiddenResponses).toEqual([]);
    expect(popupErrors).toEqual([]);
  } finally {
    await context.close();
    await fsp.rm(tempProfileDir, { recursive: true, force: true });
  }
}

test('BGG live double import via dist/chrome (1st import -> diary -> 2nd import 0 new / 0 dup / 0 403)', async ({}, testInfo) => {
  test.setTimeout(150_000);
  await runLivePlatformDoubleImport({
    platformId: 'bgg',
    platformNameRegex: /boardgamegeek|\bbgg\b/i,
    checkPlatformSession: hasBggSessionCookies,
    authHint: 'npm run test:e2e:live:auth -- --platforms=bgg',
    testInfo,
  });
});

test('Yucata live double import via dist/chrome (1st import -> diary -> 2nd import 0 new / 0 dup / 0 403)', async ({}, testInfo) => {
  test.setTimeout(150_000);
  await runLivePlatformDoubleImport({
    platformId: 'yucata',
    platformNameRegex: /yucata/i,
    checkPlatformSession: hasYucataSessionCookies,
    authHint: 'npm run test:e2e:live:auth -- --platforms=yucata',
    testInfo,
  });
});
