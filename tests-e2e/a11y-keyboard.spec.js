import { test, expect } from './fixtures/extension.js';
import { serveFixture, mockJson, mockResolve } from './helpers/routes.js';

const FINISHED_TABLE_HTML = `<!doctype html>
<html>
  <head><title>Ark Nova • Board Game Arena</title></head>
  <body>
    <a id="game_name" href="/gamepanel?game=arknova">Ark Nova</a>
    <div id="game_result">
      <div class="board-score-entry">1er - <a href="player?id=111" class="playername">Julien</a> - 114</div>
      <div class="board-score-entry">2e - <a href="player?id=222" class="playername">Alice</a> - 98</div>
    </div>
  </body>
</html>`;

test.describe('WCAG 2.2 AA keyboard & ARIA navigation (BGM-1741)', () => {
  test('popup supports bottom-nav/sub-tab arrows, star rating radiogroup without focus loss, and DM thread Escape focus restore', async ({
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
          my_rating: null,
          in_want_to_play: false,
          platform_slug: 'board-game-arena',
          platform_name: 'Board Game Arena',
        },
      ],
    });
    await mockJson(context, 'https://boardgamematcher.com/api/me/want-to-play**', { items: [] });
    await mockJson(context, 'https://boardgamematcher.com/api/me/recommendations**', {
      items: [],
      ratings_count: 10,
    });
    await mockJson(context, 'https://boardgamematcher.com/api/messages/unread-summary', {
      count: 1,
      senders: ['sophie'],
    });
    await mockJson(context, 'https://boardgamematcher.com/api/notifications', {
      notifications: [],
    });
    await mockJson(context, 'https://boardgamematcher.com/api/matches/new', { matches: [] });
    await mockJson(context, 'https://boardgamematcher.com/api/messages/threads', {
      threads: [
        {
          username: 'sophie',
          display_name: 'Sophie',
          last_message: 'Ready for Ark Nova?',
          unread: true,
        },
      ],
    });
    await mockJson(context, 'https://boardgamematcher.com/api/messages/thread/sophie**', {
      other_user: { username: 'sophie', display_name: 'Sophie' },
      messages: [
        { id: 1, from: 'sophie', body: 'Ready for Ark Nova?', created_at: '2026-12-28T10:00:00Z' },
      ],
    });

    const ratingBodies = [];
    await context.route('https://boardgamematcher.com/api/ratings/342942', async (route) => {
      ratingBodies.push(route.request().postDataJSON());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ score: ratingBodies[ratingBodies.length - 1]?.score ?? 0.5 }),
      });
    });

    const popup = await context.newPage();
    await popup.setViewportSize({ width: 380, height: 600 });
    await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);

    await expect(popup.locator('#discover-list .bgm-stars-naked')).toBeVisible({ timeout: 8000 });

    // 1. Star rating radiogroup: ArrowRight advances and commits without losing focus
    const firstHalf = popup.locator('#discover-list .bgm-star-half[role="radio"]').first();
    await firstHalf.focus();
    await popup.keyboard.press('ArrowRight');
    await popup.keyboard.press('ArrowRight');

    const focusAndChecked = await popup.evaluate(() => {
      const active = document.activeElement;
      return {
        isStarRadio: Boolean(active?.classList.contains('bgm-star-half')),
        ariaLabel: active?.getAttribute('aria-label'),
        checked: active?.getAttribute('aria-checked'),
        tabIndex: active?.getAttribute('tabindex'),
      };
    });
    expect(focusAndChecked.isStarRadio).toBe(true);
    expect(focusAndChecked.ariaLabel).toBe('1.5 / 5');
    expect(focusAndChecked.checked).toBe('true');
    expect(focusAndChecked.tabIndex).toBe('0');

    await expect.poll(() => ratingBodies.length).toBeGreaterThanOrEqual(1);
    expect(ratingBodies[ratingBodies.length - 1].score).toBe(1.5);

    // 2. Bottom nav ArrowRight switches from Discover -> For me -> To play -> Social
    await popup.locator('#bn-discover').focus();
    await popup.keyboard.press('ArrowRight');
    await expect(popup.locator('#tab-reco')).toHaveClass(/active/);
    await popup.keyboard.press('ArrowRight');
    await expect(popup.locator('#tab-playlist')).toHaveClass(/active/);
    await popup.keyboard.press('ArrowRight');
    await expect(popup.locator('#tab-dashboard')).toHaveClass(/active/);

    // 3. Players sub-tabs Activity -> Affinities -> Messages via ArrowRight, Home back to Activity
    await popup.locator('#players-tab-activity').focus();
    await popup.keyboard.press('ArrowRight');
    await expect(popup.locator('#players-tab-affinities')).toHaveAttribute('aria-selected', 'true');
    await popup.keyboard.press('ArrowRight');
    await expect(popup.locator('#players-tab-messages')).toHaveAttribute('aria-selected', 'true');
    await popup.keyboard.press('Home');
    await expect(popup.locator('#players-tab-activity')).toHaveAttribute('aria-selected', 'true');

    // 4. Open DM thread via Enter on unread button row, verify thread input gets focus, Escape restores focus
    const sophieRow = popup
      .locator('#players-content button.pl-row--btn[data-username="sophie"]')
      .first();
    await expect(sophieRow).toBeVisible({ timeout: 5000 });
    await sophieRow.focus();
    await popup.keyboard.press('Enter');

    const threadInput = popup.locator('#players-thread-input');
    await expect(threadInput).toBeVisible({ timeout: 5000 });
    await expect(threadInput).toBeFocused();

    // Tab wraps within DM thread dialog
    for (let i = 0; i < 4; i += 1) {
      await popup.keyboard.press('Tab');
      const stillInDialog = await popup.evaluate(() => {
        const dlg = document.getElementById('players-content');
        return Boolean(dlg && dlg.contains(document.activeElement));
      });
      expect(stillInDialog).toBe(true);
    }

    await popup.keyboard.press('Escape');
    await expect(popup.locator('#players-thread-input')).toHaveCount(0);
    await expect(popup.locator('#players-content [data-username="sophie"]').first()).toBeFocused();
  });

  test('catalog badge opens #bgm-cat-tooltip via keyboard focus, supports Tab & Escape focus restoration', async ({
    context,
  }) => {
    await mockJson(context, /boardgamematcher\.com\/api\/companion\/profiles\.json/, {
      version: 1,
      profiles: [
        {
          name: 'Ludiprix Price Drops',
          domain: 'ludiprix.fr',
          url_pattern: 'ludiprix\\.fr/item/pricedrops',
          card_selector: '.searchinfocontainer',
          selector: '.name a',
          image_selector: 'img',
          image_in_previous_sibling: true,
          catalog_badges: true,
          threshold: 0.8,
        },
      ],
    });
    await serveFixture(
      context,
      'https://ludiprix.fr/item/pricedrops**',
      'shops/ludiprix-pricedrops.html'
    );
    await mockJson(context, 'https://boardgamematcher.com/api/me', { id: 1, username: 'julien' });
    await mockResolve(context, (item) =>
      /stress/i.test(item.name || '')
        ? { id: 5, name: 'Stress Botics', slug: 'stress-botics', display_rating: 6.1 }
        : null
    );
    await mockJson(context, 'https://boardgamematcher.com/api/collections/5', {
      collection_types: [],
    });
    await mockJson(context, 'https://boardgamematcher.com/api/games/stress-botics/my-stats', {
      my_rating: null,
    });

    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    await worker.evaluate(() => refreshProfiles());

    const page = await context.newPage();
    await page.goto('https://ludiprix.fr/item/pricedrops?order=absolute&best=1');

    const badge = page.locator('.bgm-cat-badge').first();
    await expect(badge).toBeVisible({ timeout: 8000 });
    await badge.focus();

    const tooltip = page.locator('#bgm-cat-tooltip');
    await expect(tooltip).toBeVisible({ timeout: 5000 });
    await expect(badge).toHaveAttribute('aria-expanded', 'true');

    // ArrowDown moves focus inside Shadow DOM tooltip, Tab cycles inside it
    await page.keyboard.press('ArrowDown');
    const inTooltip = await page.evaluate(() => {
      const tip = document.getElementById('bgm-cat-tooltip');
      return Boolean(tip?.shadowRoot?.activeElement);
    });
    expect(inTooltip).toBe(true);

    await page.keyboard.press('Tab');
    const stillInTooltipAfterTab = await page.evaluate(() => {
      const tip = document.getElementById('bgm-cat-tooltip');
      return Boolean(tip?.shadowRoot?.activeElement);
    });
    expect(stillInTooltipAfterTab).toBe(true);

    // Escape closes tooltip and restores focus to .bgm-cat-badge without immediately reopening
    await page.keyboard.press('Escape');
    await expect(tooltip).toBeHidden({ timeout: 5000 });
    await expect(badge).toBeFocused();
    await expect(badge).toHaveAttribute('aria-expanded', 'false');
  });

  test('Shadow DOM post-game star rating supports ArrowRight 0.5★ keyboard preview + Enter submit and Escape dismiss', async ({
    context,
  }) => {
    await context.route('https://boardgamearena.com/table?table=54829999', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: FINISHED_TABLE_HTML,
      })
    );
    await mockJson(context, 'https://boardgamematcher.com/api/me', {
      username: 'julien',
      ratings_count: 4,
    });
    await mockJson(context, 'https://boardgamematcher.com/api/csrf', { csrftoken: 'test-csrf' });
    await mockResolve(context, {
      id: 42,
      bgg_id: 342942,
      name: 'Ark Nova',
      slug: 'ark-nova',
      display_rating: 8.5,
    });
    await mockJson(context, 'https://boardgamematcher.com/api/collections/42', {
      collection_types: [],
    });
    await mockJson(context, 'https://boardgamematcher.com/api/games/ark-nova/my-stats', {
      my_rating: null,
    });

    const ratingRequests = [];
    await context.route('https://boardgamematcher.com/api/ratings/42', async (route) => {
      ratingRequests.push(route.request().postDataJSON());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ score: ratingRequests[0]?.score ?? 3.5, id: 'r1' }),
      });
    });
    await context.route('https://boardgamematcher.com/api/plays/bga/batch', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ imported: 1, play_sessions: [{ id: 'p1' }] }),
      });
    });

    const page = await context.newPage();
    await page.goto('https://boardgamearena.com/table?table=54829999');

    const prompt = page.locator('#bgm-post-game-prompt');
    await expect(prompt).toBeVisible({ timeout: 8000 });

    const star3 = prompt.locator('.bgm-pg-star-btn[data-value="3"]');
    await star3.focus();
    await page.keyboard.press('ArrowRight');
    await expect(prompt.locator('.bgm-pg-scale')).toHaveText('3.5 ★');
    await page.keyboard.press('Enter');

    await expect.poll(() => ratingRequests.length).toBe(1);
    expect(ratingRequests[0].score).toBe(3.5);
    await expect(prompt.locator('.bgm-pg-done-title')).toBeVisible({ timeout: 5000 });

    // Escape dismisses confirmed prompt
    await page.keyboard.press('Escape');
    await expect(prompt).toHaveCount(0);
  });

  test('options page supports tablist arrows, #pattern-modal focus trap, and Escape focus restoration', async ({
    context,
    extensionId,
  }) => {
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    await worker.evaluate(() => chrome.storage.local.set({ bgmDevMode: true }));

    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/options/options.html`);

    const customTab = page.locator('button[role="tab"][data-tab="custom"]');
    await expect(customTab).toBeVisible();
    await page.locator('button[role="tab"][data-tab="notifications"]').focus();
    await page.keyboard.press('Home');

    await expect(customTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#custom-tab')).toHaveClass(/active/);

    // Open #pattern-modal via Enter on #add-pattern-btn
    const addBtn = page.locator('#add-pattern-btn');
    await addBtn.focus();
    await page.keyboard.press('Enter');

    const modal = page.locator('#pattern-modal');
    await expect(modal).not.toHaveClass(/hidden/);
    await expect(modal).toHaveAttribute('role', 'dialog');
    await expect(modal).toHaveAttribute('aria-modal', 'true');
    await expect(page.locator('#domain-input')).toBeFocused();

    // Tab wraps within #pattern-modal and never escapes behind the dialog
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press('Tab');
      const stillInModal = await page.evaluate(() => {
        const dlg = document.getElementById('pattern-modal');
        return Boolean(dlg && dlg.contains(document.activeElement));
      });
      expect(stillInModal).toBe(true);
    }

    // Escape closes modal and restores focus to #add-pattern-btn
    await page.keyboard.press('Escape');
    await expect(modal).toHaveClass(/hidden/);
    await expect(addBtn).toBeFocused();
  });

  test('Shadow DOM shop overlay supports star rating ArrowRight 0.5★ + Enter, aria-pressed pills, and Escape dismiss', async ({
    context,
  }) => {
    const url = 'https://www.philibertnet.com/fr/asmodee/12345-catan.html';
    await context.route(url, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><body id="product"><h1 class="product-title">Catan</h1></body></html>',
      })
    );
    await mockJson(context, 'https://boardgamematcher.com/api/me', { id: 1, username: 'julien' });
    await mockJson(context, 'https://boardgamematcher.com/api/csrf', { csrftoken: 'test-csrf' });
    await mockResolve(context, {
      id: 13,
      name: 'Catan',
      slug: 'catan',
      display_rating: 7.2,
    });
    await mockJson(context, 'https://boardgamematcher.com/api/collections/13', {
      collection_types: ['wanttoplay'],
    });
    await mockJson(context, 'https://boardgamematcher.com/api/games/catan/my-stats', {
      my_rating: null,
    });

    const ratingBodies = [];
    await context.route('https://boardgamematcher.com/api/ratings/13', async (route) => {
      ratingBodies.push(route.request().postDataJSON());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ score: ratingBodies[0]?.score ?? 2.5 }),
      });
    });

    const page = await context.newPage();
    await page.goto(url);

    const overlay = page.locator('#bgm-overlay');
    await expect(overlay).toBeVisible({ timeout: 8000 });
    await expect(overlay.locator('.bgm-collection-pill[data-type="wanttoplay"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    const star2 = overlay.locator('.bgm-my-star[data-value="2"]');
    await star2.focus();
    await page.keyboard.press('ArrowRight');
    await expect(overlay.locator('.bgm-my-star[data-value="3"]')).toHaveAttribute(
      'aria-label',
      '2.5 / 5'
    );
    await expect(overlay.locator('.bgm-stars-live')).toHaveText('2.5 / 5');
    await page.keyboard.press('Enter');

    await expect.poll(() => ratingBodies.length).toBe(1);
    expect(ratingBodies[0].score).toBe(2.5);
    await expect(overlay.locator('.bgm-my-star[data-value="3"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // First Escape collapses expanded floating card to compact pill (instead of destroying it)
    await page.keyboard.press('Escape');
    await expect(overlay).toBeVisible();
    await expect(overlay.locator('.bgm-floating-pill')).toBeVisible();
    await expect(overlay.locator('.bgm-floating-pill')).toHaveAttribute('aria-expanded', 'false');
    await expect(overlay.locator('.bgm-floating-pill')).toBeFocused();

    // Second Escape on compact floating pill dismisses the overlay
    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);
  });
});
