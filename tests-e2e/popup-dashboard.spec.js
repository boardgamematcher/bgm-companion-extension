import { test, expect } from './fixtures/extension.js';
import { mockJson } from './helpers/routes.js';

const FAKE_USER = {
  id: 1,
  username: 'qa_tester',
  display_name: 'QA Tester',
  preferred_language: 'en',
};

// Opens the popup with a storage overlay injected before the page scripts run.
// This avoids races with the service worker clearing/overwriting storage keys.
async function openDashboardWithStorage(context, extensionId, storageOverlay) {
  const popup = await context.newPage();
  await popup.addInitScript((overlay) => {
    const _origGet = chrome.storage.local.get.bind(chrome.storage.local);
    chrome.storage.local.get = (keys, cb) => {
      const p = _origGet(keys).then((real) => ({ ...real, ...overlay }));
      if (cb) {
        p.then(cb);
        return;
      }
      return p;
    };
  }, storageOverlay);
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);
  await popup.click('#bn-dashboard');
  return popup;
}

async function openDashboard(context, extensionId) {
  return openDashboardWithStorage(context, extensionId, {});
}

test.beforeEach(async ({ context }) => {
  await mockJson(context, 'https://boardgamematcher.com/api/me', FAKE_USER);
  await mockJson(context, 'https://boardgamematcher.com/api/plays/summary', { total: 12 });
  await mockJson(context, 'https://boardgamematcher.com/api/matches/new', { count: 3 });
  await mockJson(context, 'https://boardgamematcher.com/api/notifications/count', { count: 5 });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/me', {
    collection_types: [],
  });
});

test('logged-in dashboard renders and logged-out card is hidden', async ({
  context,
  extensionId,
}) => {
  const popup = await openDashboard(context, extensionId);
  await expect(popup.locator('#dash-logged-in')).toBeVisible({ timeout: 5000 });
  await expect(popup.locator('#dash-logged-out')).toHaveCSS('display', 'none');
});

test('unread messages badge visible when count > 0', async ({ context, extensionId }) => {
  await mockJson(context, 'https://boardgamematcher.com/api/messages/unread-summary', {}, 404);
  const popup = await openDashboardWithStorage(context, extensionId, {
    unreadMessages: { count: 4, senders: ['Alice', 'Bob', 'Carol'] },
  });
  await expect(popup.locator('#players-sub-messages-badge')).toBeVisible({ timeout: 5000 });
  await expect(popup.locator('#players-sub-messages-badge')).toHaveText('4');
  await expect(popup.locator('#players-sub-activity-badge')).toBeVisible();
  await expect(popup.locator('#players-sub-activity-badge')).toHaveText('4');
});

test('zero unread messages: badge hidden, sub-text shows "none" state', async ({
  context,
  extensionId,
}) => {
  await mockJson(context, 'https://boardgamematcher.com/api/messages/unread-summary', {}, 404);
  const popup = await openDashboardWithStorage(context, extensionId, {
    unreadMessages: { count: 0, senders: [] },
  });
  await expect(popup.locator('#dash-logged-in')).toBeVisible({ timeout: 5000 });
  await expect(popup.locator('#players-sub-messages-badge')).toHaveCSS('display', 'none');
});

test('Players panel sub-tabs render and Playlist tab opens Want to play', async ({
  context,
  extensionId,
}) => {
  const popup = await openDashboard(context, extensionId);
  await expect(popup.locator('#dash-logged-in')).toBeVisible({ timeout: 5000 });

  await expect(popup.locator('#players-panel')).toBeVisible();
  await expect(popup.locator('#players-tab-activity')).toBeVisible();
  await expect(popup.locator('#players-tab-affinities')).toBeVisible();
  await expect(popup.locator('#players-tab-messages')).toBeVisible();
  await expect(popup.locator('#players-content')).toBeVisible();

  await popup.click('#bn-playlist');
  await expect(popup.locator('#tab-playlist')).toHaveClass(/active/);
  await expect(popup.locator('#playlist-search-input')).toBeVisible();
});
