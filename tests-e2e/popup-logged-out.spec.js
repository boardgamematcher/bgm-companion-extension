import { test, expect } from './fixtures/extension.js';
import { mockJson } from './helpers/routes.js';

// Stub chrome.tabs.query so the popup thinks `fakeUrl` is the active tab.
// Must be registered via addInitScript BEFORE navigating to the popup page.
async function openPopupAt(context, extensionId, fakeUrl = 'https://example.com/') {
  const popup = await context.newPage();
  await popup.addInitScript((url) => {
    if (typeof chrome === 'undefined' || !chrome.tabs) return;
    const orig = chrome.tabs.query;
    chrome.tabs.query = (q, cb) => {
      if (q && q.active) {
        const fake = [{ id: 4242, url, active: true, windowId: 1, index: 0 }];
        if (cb) cb(fake);
        return Promise.resolve(fake);
      }
      return orig.call(chrome.tabs, q, cb);
    };
  }, fakeUrl);
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);
  return popup;
}

test.beforeEach(async ({ context }) => {
  await mockJson(context, 'https://boardgamematcher.com/api/me', {}, 401);
});

test('all 4 nav tabs render and Dashboard tab is active by default on neutral tab', async ({
  context,
  extensionId,
}) => {
  const popup = await openPopupAt(context, extensionId);
  await expect(popup.locator('#bn-discover')).toBeVisible();
  await expect(popup.locator('#bn-playlist')).toBeVisible();
  await expect(popup.locator('#bn-dashboard')).toBeVisible();
  await expect(popup.locator('#bn-extract')).toBeVisible();
  await expect(popup.locator('#bn-dashboard')).toHaveClass(/active/);
});

test('Extract tab on neutral tab: hides display mode & disabled extract button, shows sign-in CTA and play import links', async ({
  context,
  extensionId,
}) => {
  const popup = await openPopupAt(context, extensionId);
  await popup.click('#bn-extract');
  const signinCard = popup.locator('#extract-signin-card');
  await expect(signinCard).toBeVisible({ timeout: 5000 });
  await expect(signinCard).toContainText(/collection/i);
  await expect(signinCard).toContainText(/rating|notes/i);
  await expect(popup.locator('#extract-signin-btn')).toBeVisible();
  await expect(popup.locator('#extract-signup-link')).toBeVisible();

  // Neutral tab hides shop display mode + amber hint + disabled Extract button
  await expect(popup.locator('#strip-display-mode')).toBeHidden();
  await expect(popup.locator('#display-mode-hint')).toBeHidden();
  await expect(popup.locator('#extract-btn')).toBeHidden();
  await expect(popup.locator('#strip-shop-browse-link')).toBeVisible();
  await expect(popup.locator('#extract-open-bga-btn')).toBeVisible();
});

test('Extract tab on compatible shop: shows display mode toggle with first-use hint and persists selection', async ({
  context,
  extensionId,
}) => {
  const popup = await openPopupAt(
    context,
    extensionId,
    'https://www.philibertnet.com/fr/1080-jeux-de-societe'
  );
  await expect(popup.locator('#bn-extract')).toHaveClass(/active/, { timeout: 5000 });
  await expect(popup.locator('#strip-display-mode')).toBeVisible({ timeout: 5000 });

  // First-use display mode hint is visible and badge mode is active by default
  const hint = popup.locator('#display-mode-hint');
  await expect(hint).toBeVisible();
  await expect(popup.locator('#display-mode-badge')).toHaveAttribute('aria-pressed', 'true');
  await expect(popup.locator('#display-mode-inline')).toHaveAttribute('aria-pressed', 'false');

  // Switching to inline bar persists selection and dismisses first-use hint
  await popup.click('#display-mode-inline');
  await expect(popup.locator('#display-mode-inline')).toHaveAttribute('aria-pressed', 'true');
  await expect(popup.locator('#display-mode-badge')).toHaveAttribute('aria-pressed', 'false');
  await expect(hint).toBeHidden();

  // Reopening popup on a shop remembers inline mode and keeps hint dismissed
  const popup2 = await openPopupAt(
    context,
    extensionId,
    'https://www.philibertnet.com/fr/1080-jeux-de-societe'
  );
  await expect(popup2.locator('#display-mode-inline')).toHaveAttribute('aria-pressed', 'true', {
    timeout: 5000,
  });
  await expect(popup2.locator('#display-mode-hint')).toHaveCSS('display', 'none');
});

test('Games tab: shows login strip; chips and footer hidden', async ({ context, extensionId }) => {
  const popup = await openPopupAt(
    context,
    extensionId,
    'https://boardgamegeek.com/boardgame/266192/wingspan'
  );
  await expect(popup.locator('#wl-login-strip')).toBeVisible({ timeout: 5000 });
  await expect(popup.locator('#wl-footer')).toHaveCSS('display', 'none');
  await expect(popup.locator('#col-chips-row')).toHaveCSS('display', 'none');
});

test('Dashboard tab: shows signed-out card; logged-in section hidden', async ({
  context,
  extensionId,
}) => {
  const popup = await openPopupAt(context, extensionId);
  await popup.click('#bn-dashboard');
  await expect(popup.locator('#dash-logged-out')).toBeVisible({ timeout: 5000 });
  await expect(popup.locator('#dash-logged-in')).toHaveCSS('display', 'none');
});

test('Settings view: renders without auth wall', async ({ context, extensionId }) => {
  const popup = await openPopupAt(context, extensionId);
  await popup.click('#settings-btn');
  await expect(popup.locator('#view-settings')).toBeVisible({ timeout: 5000 });
});

test('BGA page: sign-in teaser row shown when logged out', async ({ context, extensionId }) => {
  const popup = await openPopupAt(
    context,
    extensionId,
    'https://boardgamearena.com/player?id=12345'
  );
  await expect(popup.locator('#bgaPanel')).toBeVisible({ timeout: 5000 });
  await expect(popup.locator('#bgaTeaserRow')).toBeVisible();
});

test('BGA page: clicking import while logged out shows BGM sign-in CTA', async ({
  context,
  extensionId,
}) => {
  const popup = await openPopupAt(
    context,
    extensionId,
    'https://boardgamearena.com/player?id=12345'
  );
  await expect(popup.locator('#bgaImportBtn')).toBeVisible({ timeout: 5000 });
  await popup.click('#bgaImportBtn');
  // The import handler detects no currentUser and surfaces the sign-in CTA
  await expect(popup.locator('#bgaSigninCta')).toBeVisible({ timeout: 3000 });
  await expect(popup.locator('#bgaStatus')).toHaveClass(/is-error/);
  await expect(popup.locator('#bgaStatus')).toContainText(/sign in|BGM|BoardGameMatcher/i);
});

test('BGG page: clicking import while logged out shows BGM sign-in CTA', async ({
  context,
  extensionId,
}) => {
  const popup = await openPopupAt(context, extensionId, 'https://boardgamegeek.com/user/julien');
  await expect(popup.locator('#bggImportBtn')).toBeVisible({ timeout: 5000 });
  await popup.click('#bggImportBtn');
  await expect(popup.locator('#bggSigninCta')).toBeVisible({ timeout: 3000 });
  await expect(popup.locator('#bggSigninCta')).toHaveAttribute(
    'href',
    /https:\/\/boardgamematcher\.com\/auth\/login/
  );
  await expect(popup.locator('#bggStatus')).toHaveClass(/is-error/);
});

test('Yucata page: clicking import while logged out shows BGM sign-in CTA', async ({
  context,
  extensionId,
}) => {
  const popup = await openPopupAt(context, extensionId, 'https://www.yucata.de/en/GameHistory');
  await expect(popup.locator('#yucataImportBtn')).toBeVisible({ timeout: 5000 });
  await popup.click('#yucataImportBtn');
  await expect(popup.locator('#yucataSigninCta')).toBeVisible({ timeout: 3000 });
  await expect(popup.locator('#yucataSigninCta')).toHaveAttribute(
    'href',
    /https:\/\/boardgamematcher\.com\/auth\/login/
  );
  await expect(popup.locator('#yucataStatus')).toHaveClass(/is-error/);
});
