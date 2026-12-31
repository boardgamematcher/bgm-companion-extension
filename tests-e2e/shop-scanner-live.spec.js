import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { stageUnpackedChrome } from '../scripts/package-chrome.mjs';
import {
  REPO_ROOT,
  checkBgaLivePrereqs,
  cloneProfileToTempDir,
  getExtensionId,
  launchDistChromeWithProfile,
} from './helpers/bga-live.js';

const prereqs = checkBgaLivePrereqs(REPO_ROOT);

test.skip(!prereqs.ready, prereqs.reason);

const LUDIPRIX_SEARCH_URL = 'https://ludiprix.fr/item/search/?tags=2';
const LUDIPRIX_HAMLET_URL = 'https://ludiprix.fr/item/show/55129/hamlet';

async function extractGamesFromLiveTab(worker, targetUrl) {
  return worker.evaluate(async (urlPrefix) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => (t.url || '').startsWith(urlPrefix));
    if (!tab?.id) throw new Error(`Tab not found for ${urlPrefix}`);
    const support = await new Promise((resolve) => {
      const pattern = globalThis.findPatternForDomain(new URL(tab.url).hostname, tab.url);
      resolve(pattern);
    });
    const res = await chrome.tabs.sendMessage(tab.id, {
      action: 'extractGames',
      pattern: support,
    });
    return { tabUrl: tab.url, patternName: support?.name || null, res };
  }, targetUrl);
}

async function submitExtractionWithRetry(worker, payload) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await worker.evaluate((p) => BgmClient.submitExtraction(p), payload);
    } catch (err) {
      if (!/429/.test(err?.message || '') || attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 3_000 * (attempt + 1)));
    }
  }
}

test('Live Shop Scanner E2E via dist/chrome (Ludiprix search + Hamlet product -> real BGM /extract, 0 403)', async () => {
  test.setTimeout(120_000);

  const { config } = prereqs;
  if (!fs.existsSync(path.join(config.distChromeDir, 'manifest.json'))) {
    stageUnpackedChrome(config.distChromeDir);
  }

  const tempProfileDir = await cloneProfileToTempDir(config.profileDir);
  const context = await launchDistChromeWithProfile(config.distChromeDir, tempProfileDir, {
    headful: config.headful,
  });

  const bgm403s = [];
  context.on('response', (res) => {
    if (res.status() === 403 && res.url().startsWith(config.bgmBaseUrl)) {
      bgm403s.push({ status: res.status(), url: res.url() });
    }
  });

  try {
    const { worker } = await getExtensionId(context);

    // 1. Ludiprix search page -> content script extraction -> real BGM /api/extract/extension -> results page + reload
    const searchPage = await context.newPage();
    await searchPage.goto(LUDIPRIX_SEARCH_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await searchPage.waitForTimeout(1500);

    const searchExtraction = await extractGamesFromLiveTab(
      worker,
      'https://ludiprix.fr/item/search'
    );
    expect(searchExtraction.patternName).toMatch(/ludiprix/i);
    const extractedGames = searchExtraction.res?.games || [];
    expect(
      extractedGames.length,
      'Ludiprix search page should extract at least 5 games'
    ).toBeGreaterThanOrEqual(5);

    const submitSearch = await submitExtractionWithRetry(worker, {
      source: 'ludiprix.fr',
      url: searchExtraction.tabUrl,
      games: extractedGames.slice(0, 15),
    });
    expect(
      submitSearch?.job_id,
      `Expected job_id from /api/extract/extension, got ${JSON.stringify(submitSearch)}`
    ).toBeTruthy();

    const resultsUrl = `${config.bgmBaseUrl}/extract?job=${encodeURIComponent(submitSearch.job_id)}`;
    const resultsPage = await context.newPage();
    await resultsPage.goto(resultsUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await expect(resultsPage.locator('body')).not.toContainText(/No URL or text provided/i);
    await resultsPage.reload({ waitUntil: 'domcontentloaded' });
    await expect(resultsPage.locator('body')).not.toContainText(/No URL or text provided/i);
    await resultsPage.close();
    await searchPage.close();

    // 2. Ludiprix product page (Hamlet, bgg_id 276086) -> real BGM match
    const productPage = await context.newPage();
    await productPage.goto(LUDIPRIX_HAMLET_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await productPage.waitForTimeout(1500);

    const hamletExtraction = await extractGamesFromLiveTab(
      worker,
      'https://ludiprix.fr/item/show/55129'
    );
    const hamletGames = hamletExtraction.res?.games || [];
    expect(hamletGames.length).toBeGreaterThanOrEqual(1);
    expect(hamletGames[0].name).toMatch(/hamlet/i);

    const submitHamlet = await submitExtractionWithRetry(worker, {
      source: 'ludiprix.fr',
      url: hamletExtraction.tabUrl,
      games: hamletGames,
    });
    expect(
      submitHamlet?.job_id,
      `Expected job_id for Hamlet, got ${JSON.stringify(submitHamlet)}`
    ).toBeTruthy();
    const hamletBgmUrl = `${config.bgmBaseUrl}/extract?job=${encodeURIComponent(submitHamlet.job_id)}`;
    const hamletBgmPage = await context.newPage();
    await hamletBgmPage.goto(hamletBgmUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await expect(hamletBgmPage.locator('body')).toContainText(/Hamlet/i);
    await hamletBgmPage.close();
    await productPage.close();

    expect(bgm403s, `Unexpected BGM HTTP 403 responses: ${JSON.stringify(bgm403s)}`).toEqual([]);
  } finally {
    await context.close();
    await fsp.rm(tempProfileDir, { recursive: true, force: true });
  }
});
