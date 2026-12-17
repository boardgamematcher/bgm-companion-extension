import { test, expect } from './fixtures/extension.js';
import { mockJson } from './helpers/routes.js';

const PLATFORMS = [
  {
    name: 'BGA',
    platformId: 'bga',
    fakeUrl: 'https://boardgamearena.com/bga/account/playerprofile?id=1',
    panelId: 'bgaPanel',
    importBtnId: 'bgaImportBtn',
    statusId: 'bgaStatus',
  },
  {
    name: 'Yucata',
    platformId: 'yucata',
    fakeUrl: 'https://www.yucata.de/en/Account/Profile',
    panelId: 'yucataPanel',
    importBtnId: 'yucataImportBtn',
    statusId: 'yucataStatus',
  },
  {
    name: 'BGG',
    platformId: 'bgg',
    fakeUrl: 'https://boardgamegeek.com/user/someone',
    panelId: 'bggPanel',
    importBtnId: 'bggImportBtn',
    statusId: 'bggStatus',
  },
  {
    name: 'Tabletopia',
    platformId: 'tabletopia',
    fakeUrl: 'https://tabletopia.com/profile/someone',
    panelId: 'tabletopiaPanel',
    importBtnId: 'tabletopiaImportBtn',
    statusId: 'tabletopiaStatus',
  },
  {
    name: 'Ludopedia',
    platformId: 'ludopedia',
    fakeUrl: 'https://www.ludopedia.com.br/usuario/someone',
    panelId: 'ludopediaPanel',
    importBtnId: 'ludopediaImportBtn',
    statusId: 'ludopediaStatus',
  },
];

// Stub chrome.tabs.query to return a fake active tab matching `fakeUrl`, and
// stub chrome.tabs.sendMessage to capture the import message and respond with
// a canned success payload. Both must be in place before popup.js runs.
async function stubTabsForPlatform(page, fakeUrl, expectedPlatform) {
  await page.addInitScript(
    ({ url, platform }) => {
      if (typeof chrome === 'undefined' || !chrome.tabs) return;
      const fakeTab = { id: 4242, url, active: true, windowId: 1, index: 0 };
      const origQuery = chrome.tabs.query;
      chrome.tabs.query = (q, cb) => {
        if (q && q.active) {
          const fake = [fakeTab];
          if (cb) cb(fake);
          return Promise.resolve(fake);
        }
        return origQuery.call(chrome.tabs, q, cb);
      };
      window.__sentMessages = [];
      chrome.tabs.sendMessage = (tabId, msg, cb) => {
        window.__sentMessages.push({ tabId, msg });
        const response =
          msg && msg.action === 'runPlatformImport' && msg.platform === platform
            ? { success: true, data: { imported: 7, duplicates: 2, skipped: 1 } }
            : null;
        if (cb) cb(response);
        return Promise.resolve(response);
      };
    },
    { url: fakeUrl, platform: expectedPlatform }
  );
}

test.describe('play-history platform smoke tests', () => {
  test.beforeEach(async ({ context }) => {
    await mockJson(context, 'https://boardgamematcher.com/api/me', {
      id: 1,
      email: 'qa@example.com',
      username: 'qa',
    });
  });

  for (const p of PLATFORMS) {
    test(`${p.name}: panel shows, import click sends right message + reflects status`, async ({
      context,
      extensionId,
    }) => {
      const popup = await context.newPage();
      await stubTabsForPlatform(popup, p.fakeUrl, p.platformId);
      await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);

      await expect(popup.locator('#strip-play')).toHaveClass(/active/, { timeout: 5000 });

      const panel = popup.locator(`#${p.panelId}`);
      await expect(panel).toBeVisible({ timeout: 5000 });

      const importBtn = popup.locator(`#${p.importBtnId}`);
      await expect(importBtn).toBeVisible();
      await importBtn.click();

      const status = popup.locator(`#${p.statusId}`);
      await expect(status).toContainText(/7/, { timeout: 5000 });
      await expect(status).toContainText(/2/);
      await expect(status).toHaveClass(/is-success/);

      const sent = await popup.evaluate(() => window.__sentMessages || []);
      expect(sent.length).toBeGreaterThanOrEqual(1);
      expect(
        sent.some(
          (m) =>
            m.msg?.action === 'runPlatformImport' &&
            m.msg?.platform === p.platformId &&
            m.msg?.mode === 'plays'
        )
      ).toBe(true);
    });
  }
});

test.describe('play-history signed-out BGM preflight across all 5 platforms', () => {
  test.beforeEach(async ({ context }) => {
    await mockJson(context, 'https://boardgamematcher.com/api/me', {}, 401);
  });

  for (const p of PLATFORMS) {
    test(`${p.name}: clicking import while signed out shows CTA and sends zero scrape messages`, async ({
      context,
      extensionId,
    }) => {
      const popup = await context.newPage();
      await stubTabsForPlatform(popup, p.fakeUrl, p.platformId);
      await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);

      const importBtn = popup.locator(`#${p.importBtnId}`);
      await expect(importBtn).toBeVisible({ timeout: 5000 });
      await importBtn.click();

      const cta = popup.locator(`#${p.platformId}SigninCta`);
      await expect(cta).toBeVisible({ timeout: 3000 });
      await expect(cta).toHaveAttribute('href', new RegExp(`utm_content=import-${p.platformId}`));
      await expect(popup.locator(`#${p.statusId}`)).toHaveClass(/is-error/);

      const sent = await popup.evaluate(() => window.__sentMessages || []);
      expect(sent).toHaveLength(0);
    });
  }
});
