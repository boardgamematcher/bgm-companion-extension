import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures/extension.js';
import { mockJson, mockResolve } from './helpers/routes.js';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag22aa'];

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

const FINISHED_TABLE_HTML = `<!doctype html>
<html lang="en">
  <head><title>Ark Nova • Board Game Arena</title></head>
  <body>
    <main>
      <h1>Table Results</h1>
      <a id="game_name" href="/gamepanel?game=arknova">Ark Nova</a>
      <div id="game_result">
        <div class="board-score-entry">1er - <a href="player?id=111" class="playername">Julien</a> - 114</div>
        <div class="board-score-entry">2e - <a href="player?id=222" class="playername">Alice</a> - 98</div>
      </div>
    </main>
  </body>
</html>`;

async function analyzeWithAxe(page, includeSelector = null) {
  let builder = new AxeBuilder({ page }).withTags(WCAG_TAGS);
  if (includeSelector) {
    builder = builder.include(includeSelector);
  }
  const results = await builder.analyze();
  return results.violations;
}

test.describe('WCAG 2.2 AA automated axe-core scans (BGM-1742)', () => {
  test('popup.html passes axe-core in Dark and Light themes', async ({ context, extensionId }) => {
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
      count: 0,
      senders: [],
    });
    await mockJson(context, 'https://boardgamematcher.com/api/notifications', {
      notifications: [],
    });
    await mockJson(context, 'https://boardgamematcher.com/api/matches/new', { matches: [] });

    const popup = await context.newPage();
    await popup.setViewportSize({ width: 380, height: 600 });
    await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);
    await expect(popup.locator('#discover-list .bgm-stars-naked')).toBeVisible({ timeout: 8000 });

    const darkViolations = await analyzeWithAxe(popup);
    expect(darkViolations, 'popup.html Dark theme axe violations').toEqual([]);

    await popup.click('#settings-btn');
    await popup.click('#setting-theme-light');
    await popup.click('#settings-back-btn');

    const lightViolations = await analyzeWithAxe(popup);
    expect(lightViolations, 'popup.html Light theme axe violations').toEqual([]);
  });

  test('options.html passes axe-core in Dark, Light, and open #pattern-modal', async ({
    context,
    extensionId,
  }) => {
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    await worker.evaluate(() => chrome.storage.local.set({ bgmDevMode: true }));

    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/src/options/options.html`);
    await expect(options.locator('main')).toBeVisible();

    const darkViolations = await analyzeWithAxe(options);
    expect(darkViolations, 'options.html Dark theme axe violations').toEqual([]);

    await options.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light');
      document.body.setAttribute('data-theme', 'light');
    });
    // Wait for the 150ms CSS color transition from dark (#f5a623) to light (#8c5200) to settle.
    await expect(options.locator('.tab-btn.active')).toHaveCSS('color', 'rgb(140, 82, 0)');
    await expect(options.locator('#refresh-profiles-btn')).toHaveCSS('color', 'rgb(140, 82, 0)');
    const lightViolations = await analyzeWithAxe(options);
    expect(lightViolations, 'options.html Light theme axe violations').toEqual([]);

    await options.click('button[data-tab="custom"]');
    await options.click('#add-pattern-btn');
    await expect(options.locator('#pattern-modal')).not.toHaveClass(/hidden/);

    const modalViolations = await analyzeWithAxe(options);
    expect(modalViolations, 'options.html #pattern-modal open axe violations').toEqual([]);
  });

  test('Shadow DOM bgm-game-card (#bgm-overlay) passes axe-core', async ({ context }) => {
    const url = 'https://www.philibertnet.com/fr/asmodee/12345-catan.html';
    await context.route(url, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html>
          <html lang="en">
            <head><title>Catan - Philibert</title></head>
            <body id="product"><main><h1 class="product-title">Catan</h1></main></body>
          </html>`,
      })
    );

    await mockResolve(context, {
      id: 13,
      name: 'Catan',
      slug: 'catan',
      display_rating: 4.2,
      image_url: 'https://images.boardgamematcher.com/catan.png',
    });
    await mockJson(context, 'https://boardgamematcher.com/api/collections/13', {
      collection_types: ['own'],
    });
    await context.route('https://images.boardgamematcher.com/catan.png', (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
    );

    const page = await context.newPage();
    await page.goto(url);

    const overlay = page.locator('#bgm-overlay');
    await expect(overlay.locator('.bgm-strip-card')).toBeVisible({ timeout: 8000 });

    const violations = await analyzeWithAxe(page, '#bgm-overlay');
    expect(violations, 'Shadow DOM bgm-game-card axe violations').toEqual([]);
  });

  test('Shadow DOM bga-post-game-prompt (#bgm-post-game-prompt) passes axe-core', async ({
    context,
  }) => {
    await context.route('https://boardgamearena.com/table?table=54829103', (route) =>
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
    await mockJson(context, 'https://boardgamematcher.com/api/csrf', {
      csrftoken: 'test-csrf-token',
    });
    await mockResolve(context, {
      id: 42,
      bgg_id: 342942,
      name: 'Ark Nova',
      slug: 'ark-nova',
      display_rating: 4.4,
    });
    await mockJson(context, 'https://boardgamematcher.com/api/collections/42', {
      collection_types: [],
    });
    await mockJson(context, 'https://boardgamematcher.com/api/games/ark-nova/my-stats', {
      my_rating: null,
    });

    const page = await context.newPage();
    await page.goto('https://boardgamearena.com/table?table=54829103');

    const prompt = page.locator('#bgm-post-game-prompt');
    await expect(prompt).toBeVisible({ timeout: 8000 });

    const violations = await analyzeWithAxe(page, '#bgm-post-game-prompt');
    expect(violations, 'Shadow DOM bga-post-game-prompt axe violations').toEqual([]);
  });
});
