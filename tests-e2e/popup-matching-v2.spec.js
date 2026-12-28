import { test, expect } from './fixtures/extension.js';
import { mockJson } from './helpers/routes.js';

const SCRATCH_DIR = process.env.BGM_SCREENSHOT_DIR || '';

test('For me (Pour moi) shows qualitative match_tier, dismisses via POST, and renders explicit fallback mode', async ({
  context,
  extensionId,
}) => {
  const dismissedIds = [];

  await mockJson(context, 'https://boardgamematcher.com/api/me', {
    id: 1,
    username: 'julien',
    display_name: 'Julien',
    preferred_language: 'fr',
    languages_spoken: ['fr', 'en'],
    timezone: 'Europe/Paris',
    digital_platforms: ['board-game-arena'],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/me/platform-arrivals**', {
    items: [],
    filtered_by_user_platforms: true,
  });
  await mockJson(context, 'https://boardgamematcher.com/api/me/want-to-play**', { items: [] });
  await mockJson(context, 'https://boardgamematcher.com/api/me/recommendations', {
    ratings_count: 14,
    fallback_mode: 'personalized',
    items: [
      {
        boardgame_id: 'bg-1',
        name: 'Dune: Imperium',
        slug: 'dune-imperium',
        display_rating: 4.4,
        in_want_to_play: false,
        match_tier: 'strong',
        is_fallback: false,
        explanation: {
          code: 'liked_mechanics',
          params: { anchor: 'Ark Nova', m1: 'Deck Building', m2: 'Worker Placement' },
        },
        platforms: [{ slug: 'board-game-arena', name: 'Board Game Arena' }],
      },
      {
        boardgame_id: 'bg-2',
        name: 'Cascadia',
        slug: 'cascadia',
        display_rating: 4.1,
        in_want_to_play: false,
        match_tier: 'good',
        is_fallback: false,
        explanation: {
          code: 'interest_category',
          params: { anchor: 'Azul', category: 'Abstract' },
        },
        platforms: [{ slug: 'board-game-arena', name: 'Board Game Arena' }],
      },
    ],
  });
  await context.route(
    'https://boardgamematcher.com/api/me/recommendations/*/dismiss',
    async (route) => {
      const headers = route.request().headers();
      const ct = headers['content-type'] || '';
      if (!ct.includes('application/json')) {
        await route.fulfill({
          status: 403,
          contentType: 'text/html; charset=utf-8',
          body: '<html><body>Cloudflare 403: missing Content-Type</body></html>',
        });
        return;
      }
      const parts = new URL(route.request().url()).pathname.split('/');
      dismissedIds.push(parts[4]);
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ dismissed: true }),
      });
    }
  );

  const popup = await context.newPage();
  await popup.setViewportSize({ width: 380, height: 600 });
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);

  await popup.click('#bn-reco');
  await expect(popup.locator('#tab-reco')).toHaveClass(/active/);
  await expect(popup.locator('#reco-list')).toContainText('Forte affinité');
  await expect(popup.locator('#reco-list')).toContainText('Bon match');
  await expect(popup.locator('#reco-list')).toContainText(
    'Parce que vous avez aimé Ark Nova · Deck Building & Worker Placement'
  );
  // Zero % displayed in For me
  const recoText = await popup.locator('#reco-list').textContent();
  expect(recoText).not.toMatch(/\d+\s*%/);

  if (SCRATCH_DIR) {
    await popup.screenshot({ path: `${SCRATCH_DIR}/for-me-personalized.png` });
  }

  // Dismiss Dune: Imperium (must not open card tab and must persist without reappearing)
  const pagesBeforeDismiss = context.pages().length;
  await popup.click('[data-dismiss-game-id="bg-1"]');
  await expect(popup.locator('#reco-list')).not.toContainText('Dune: Imperium');
  await expect(popup.locator('#reco-list')).toContainText('Cascadia');
  await popup.waitForTimeout(100);
  expect(context.pages()).toHaveLength(pagesBeforeDismiss);
  expect(dismissedIds).toEqual(['bg-1']);

  // Reload in fallback mode
  await mockJson(context, 'https://boardgamematcher.com/api/me/recommendations', {
    ratings_count: 0,
    fallback_mode: 'platform_top_fallback',
    items: [
      {
        boardgame_id: 'bg-fb',
        name: '7 Wonders',
        slug: '7-wonders',
        display_rating: 3.9,
        match_tier: null,
        is_fallback: true,
        explanation: { code: 'platform_top_fallback', params: {} },
      },
    ],
  });
  await popup.reload();
  await popup.click('#bn-reco');
  await expect(popup.locator('#reco-list .ed-fallback-banner')).toContainText(
    'Populaire sur vos plateformes'
  );
  await expect(popup.locator('#reco-list .ed-tier-badge--fallback')).toContainText(
    'Populaire sur vos plateformes'
  );
  if (SCRATCH_DIR) {
    await popup.screenshot({ path: `${SCRATCH_DIR}/for-me-fallback.png` });
  }
});

test('Social -> Matches renders top_shared_game.name, moderate ~%, hides <55%, and localizes explanation_items', async ({
  context,
  extensionId,
}) => {
  await mockJson(context, 'https://boardgamematcher.com/api/me', {
    id: 1,
    username: 'julien',
    display_name: 'Julien',
    preferred_language: 'fr',
    languages_spoken: ['fr'],
    timezone: 'Europe/Paris',
  });
  await mockJson(context, 'https://boardgamematcher.com/api/me/platform-arrivals**', { items: [] });
  await mockJson(context, 'https://boardgamematcher.com/api/me/want-to-play**', { items: [] });
  await mockJson(context, 'https://boardgamematcher.com/api/messages/unread-summary', {
    count: 0,
    senders: [],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/notifications', { notifications: [] });
  await mockJson(context, 'https://boardgamematcher.com/api/matches/new', {
    is_cold_start: false,
    matches: [
      {
        user_id: 'u-lucas',
        username: 'lucas',
        display_name: 'Lucas',
        score: 78,
        confidence: 'moderate',
        taste_similarity: { score: 78, shared_rated_count: 5, confidence: 'moderate' },
        shared_game_count: 5,
        top_shared_game: { name: 'Ark Nova', my_rating: 4.5, their_rating: 4.5 },
        explanation_items: [
          {
            code: 'shared_rated_boardgame',
            params: { boardgame: 'Ark Nova', rating: '4.5', my_rating: 4.5, their_rating: 4.5 },
          },
          { code: 'shared_availability', params: { slot: 'sat_evening' } },
        ],
      },
      {
        user_id: 'u-chloe',
        username: 'chloe',
        display_name: 'Chloé',
        score: 86,
        confidence: 'high',
        taste_similarity: { score: 86, shared_rated_count: 11, confidence: 'high' },
        shared_game_count: 11,
        top_shared_game: { name: 'Wingspan', my_rating: 4, their_rating: 4.5 },
        explanation_items: [{ code: 'mutual_friends', params: { count: 2 } }],
      },
      {
        user_id: 'u-leo',
        username: 'leo',
        display_name: 'Léo',
        score: 45,
        confidence: 'moderate',
        taste_similarity: { score: 45, shared_rated_count: 4, confidence: 'moderate' },
        shared_game_count: 4,
        explanation_items: [{ code: 'play_pace_turn_based', params: {} }],
      },
      {
        user_id: 'u-nina',
        username: 'nina',
        display_name: 'Nina',
        score: 75,
        confidence: null,
        taste_similarity: { score: 75, shared_rated_count: 2, confidence: null },
        shared_game_count: 2,
        top_shared_game: { name: 'Azul', my_rating: 4.5, their_rating: 4 },
      },
    ],
  });

  const popup = await context.newPage();
  await popup.setViewportSize({ width: 380, height: 600 });
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);

  await popup.click('#bn-dashboard');
  await expect(popup.locator('#players-tab-affinities')).toContainText('Matchs');
  await popup.click('#players-tab-affinities');

  const content = popup.locator('#players-content');
  await expect(content.locator('.pl-matches-catch')).toBeVisible();
  await expect(content).not.toContainText('[object Object]');

  const lucasRow = content.locator('[data-match-username="lucas"]');
  await expect(lucasRow.locator('.pl-score')).toHaveText('~78%');
  await expect(lucasRow).toContainText('4.5★ sur Ark Nova comme vous');
  await expect(lucasRow).toContainText('Joue le samedi soir');

  const chloeRow = content.locator('[data-match-username="chloe"]');
  await expect(chloeRow.locator('.pl-score')).toHaveText('86%');
  await expect(chloeRow).toContainText('Wingspan');
  await expect(chloeRow).toContainText('2 amis en commun');

  const leoRow = content.locator('[data-match-username="leo"]');
  await expect(leoRow.locator('.pl-score')).toHaveCount(0);
  await expect(leoRow).toContainText('Tour par tour');

  const ninaRow = content.locator('[data-match-username="nina"]');
  await expect(ninaRow.locator('.pl-score')).toHaveCount(0);
  await expect(ninaRow).toContainText('Azul (4.5★ / 4★)');

  if (SCRATCH_DIR) {
    await popup.screenshot({ path: `${SCRATCH_DIR}/social-matches.png` });
  }
});

test('notification-poller service worker gates newMatches notifications strictly on v2 thresholds', async ({
  context,
}) => {
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');

  const created = await worker.evaluate(async () => {
    const notifications = [];
    const store = { notifiedMatchIds: [1], matchNotifEnabled: true };
    let payload = {
      is_cold_start: false,
      matches: [
        { user_id: 1, username: 'seed', score: 85, confidence: 'high' },
        { user_id: 2, username: 'cold', score: 90, confidence: 'high', cold_start: true },
        { user_id: 3, username: 'nullscore', score: null, confidence: null },
        { user_id: 4, username: 'mod65', score: 65, confidence: 'moderate' },
        { user_id: 5, username: 'high60', score: 60, confidence: 'high' },
      ],
    };

    const client = globalThis.createBgmClient({
      defaultBaseUrl: 'https://boardgamematcher.com',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => payload,
      }),
    });

    const poller = globalThis.createNotificationPoller({
      bgmClient: client,
      storageLocal: {
        get: async (k) => (k in store ? { [k]: store[k] } : {}),
        set: async (obj) => Object.assign(store, obj),
        remove: async (k) => delete store[k],
      },
      storageSession: {
        get: async () => ({}),
        set: async () => {},
        remove: async () => {},
      },
      notificationsApi: {
        create: (id, opts) => notifications.push({ id, opts }),
        clear: () => {},
      },
      i18nApi: {
        getMessage: (key, subs = []) => `${key}:${subs.join('|')}`,
      },
    });

    await poller.pollFeed('newMatches');
    return notifications;
  });

  expect(created).toHaveLength(1);
  expect(created[0].opts.message).toBe('notifMatchOne:high60|60');
});
