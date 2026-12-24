import { test, expect } from './fixtures/extension.js';
import { mockJson } from './helpers/routes.js';

test('Direction A popup navigates across all 4 pillar tabs + Settings & Account with zero legacy clutter', async ({
  context,
  extensionId,
}) => {
  await mockJson(context, 'https://boardgamematcher.com/api/me', {
    id: 1,
    username: 'julien',
    display_name: 'Julien',
    preferred_language: 'en',
    languages_spoken: ['fr', 'en'],
    timezone: 'Europe/Paris',
    digital_platforms: ['board-game-arena'],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/me/platform-arrivals**', {
    filtered_by_user_platforms: true,
    items: [
      {
        boardgame_id: 342942,
        name: 'Ark Nova',
        slug: 'ark-nova',
        display_rating: 4.4,
        my_rating: 4.5,
        in_want_to_play: true,
        platform_slug: 'board-game-arena',
        platform_name: 'Board Game Arena',
      },
    ],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/me/want-to-play**', {
    items: [
      {
        boardgame_id: 342942,
        name: 'Ark Nova',
        slug: 'ark-nova',
        display_rating: 4.4,
        my_rating: 4.5,
        platforms: [{ slug: 'board-game-arena', name: 'BGA' }],
      },
    ],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/me/recommendations**', {
    items: [],
    ratings_count: 10,
  });
  await mockJson(context, 'https://boardgamematcher.com/api/messages/unread-summary', {
    count: 1,
    senders: ['sophie'],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/notifications', { notifications: [] });
  await mockJson(context, 'https://boardgamematcher.com/api/matches/new', {
    matches: [{ username: 'lucas', display_name: 'Lucas', score: 0.92, top_shared_game: 'Ark Nova' }],
  });

  const popup = await context.newPage();
  await popup.setViewportSize({ width: 380, height: 600 });
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);

  // Header is clean: no legacy theme-toggle or msg-banner visible
  await expect(popup.locator('#theme-toggle-btn')).toBeHidden();
  await expect(popup.locator('#msg-banner')).toBeHidden();

  // Panel 1: Discover
  await expect(popup.locator('#tab-discover')).toHaveClass(/active/, { timeout: 8000 });
  await expect(popup.locator('#discover-list')).toContainText('Ark Nova');

  // Panel 2: Playlist
  await popup.click('#bn-playlist');
  await expect(popup.locator('#tab-playlist')).toHaveClass(/active/);
  await expect(popup.locator('#playlist-list')).toContainText('Ark Nova');

  // Panel 3: Players
  await popup.click('#bn-dashboard');
  await expect(popup.locator('#tab-dashboard')).toHaveClass(/active/);
  await expect(popup.locator('#players-panel')).toBeVisible();
  await expect(popup.locator('#players-content')).toContainText('sophie');

  // Panel 4: Import (pure Direction A, legacy .ext-strips hidden, 1-click BGA CTA visible)
  await popup.click('#bn-extract');
  await expect(popup.locator('#tab-extract')).toHaveClass(/active/);
  await expect(popup.locator('#import-panel')).toBeVisible();
  await expect(popup.locator('#import-bga-hero-btn')).toBeVisible();
  await expect(popup.locator('.ext-strips')).toBeHidden();

  // Panel 5: Settings & Panel 6: Account
  await popup.click('#settings-btn');
  await expect(popup.locator('#view-settings')).toBeVisible();
  await popup.click('#settings-back-btn');
  await expect(popup.locator('#view-settings')).toBeHidden();

  await popup.click('#user-avatar');
  await expect(popup.locator('#view-account')).toBeVisible();
  await expect(popup.locator('#account-display-name')).toHaveText('Julien');
  await popup.click('#account-back-btn');
  await expect(popup.locator('#view-account')).toBeHidden();
});

test('Direction A signed-out Import tab shows BGA 1-click sign-in guidance without duplicate legacy card', async ({
  context,
  extensionId,
}) => {
  await mockJson(context, 'https://boardgamematcher.com/api/me', {}, 401);

  const popup = await context.newPage();
  await popup.setViewportSize({ width: 380, height: 600 });
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);

  await popup.click('#bn-extract');
  await expect(popup.locator('#tab-extract')).toHaveClass(/active/);
  await expect(popup.locator('#import-signedout-card')).toBeVisible();
  await expect(popup.locator('#import-signedout-bgm-btn')).toBeVisible();
  await expect(popup.locator('#extract-signin-card')).toBeHidden();
});
