import { readFile } from 'node:fs/promises';
import { test, expect } from './fixtures/extension.js';
import { serveFixture, mockJson, pinActiveTab } from './helpers/routes.js';

test('Philibert product page renders the BGM overlay (BGM-976)', async ({ context }) => {
  await serveFixture(
    context,
    'https://www.philibertnet.com/fr/asmodee/12345-catan.html',
    'shops/philibert-product.html'
  );

  await mockJson(context, 'https://boardgamematcher.com/api/games/search**', {
    games: [{ id: 13, name: 'Catan', slug: 'catan', display_rating: 7.2 }],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/13', {
    collection_types: ['own', 'played'],
  });

  const page = await context.newPage();
  await page.goto('https://www.philibertnet.com/fr/asmodee/12345-catan.html');

  const overlay = page.locator('#bgm-overlay');
  await expect(overlay).toBeVisible({ timeout: 8000 });
  await expect(overlay.locator('.bgm-overlay-game-name')).toHaveText('Catan');
  await expect(overlay.locator('.bgm-overlay-rating')).toBeVisible();
  await expect(overlay.locator('.bgm-collection-pill[data-type="own"].bgm-active')).toHaveCount(1);
  await expect(overlay.locator('.bgm-collection-pill[data-type="played"].bgm-active')).toHaveCount(
    1
  );
  await expect(
    overlay.locator('.bgm-collection-pill[data-type="wishlist"].bgm-active')
  ).toHaveCount(0);
  await expect(overlay.locator('.bgm-overlay-open-link')).toHaveAttribute(
    'href',
    'https://boardgamematcher.com/game/catan'
  );
});

test('Philibert non-product page does not render the overlay', async ({ context }) => {
  await serveFixture(
    context,
    'https://www.philibertnet.com/fr/jeux-de-societe',
    'shops/philibert-search.html'
  );
  const page = await context.newPage();
  await page.goto('https://www.philibertnet.com/fr/jeux-de-societe');
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(500);
  await expect(page.locator('#bgm-overlay')).toHaveCount(0);
});

test('Parkage expansion page cannot display the base game when only that game is found', async ({
  context,
}) => {
  const url = 'https://www.parkage.com/fr/941980-root-monde-souterrain';
  await context.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Root - Monde Souterrain</h1>' })
  );
  await mockJson(context, 'https://boardgamematcher.com/api/games/search**', {
    games: [{ id: 1, name: 'Root', slug: 'root' }],
  });
  const page = await context.newPage();
  await page.goto(url);
  await expect(page.locator('#bgm-overlay .bgm-overlay-error')).toBeVisible();
  await expect(page.locator('#bgm-overlay .bgm-overlay-open-link')).toHaveCount(0);
});

test('Philibert Heat uses player counts for both the overlay and popup', async ({
  context,
  extensionId,
}) => {
  const url = 'https://www.philibertnet.com/fr/days-of-wonder/12345-heat.html';
  const profiles = JSON.parse(
    await readFile(new URL('../patterns/built-in.json', import.meta.url), 'utf8')
  );
  await mockJson(
    context,
    /boardgamematcher\.com\/api\/companion\/profiles\.json/,
    profiles
  );
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  await worker.evaluate(() => refreshProfiles());
  await context.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<body id="product"><h1 class="product-title">Heat</h1><span class="product-top-features__item-label">1 à 6 joueurs</span></body>',
    })
  );
  await mockJson(context, 'https://boardgamematcher.com/api/games/search**', {
    games: [
      { id: 1, name: 'Heat', slug: 'heat', min_players: 3, max_players: 5 },
      {
        id: 2,
        name: 'Heat: Pedal to the Metal',
        matched_name: 'Heat',
        slug: 'heat-pedal-to-the-metal',
        min_players: 1,
        max_players: 6,
      },
    ],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/2', {
    collection_types: ['wanttoplay'],
  });
  await mockJson(
    context,
    'https://boardgamematcher.com/api/games/heat-pedal-to-the-metal/my-stats',
    { my_rating: 4 }
  );
  await mockJson(context, 'https://boardgamematcher.com/api/me', {}, 401);
  const page = await context.newPage();
  await page.goto(url);
  const expected = 'https://boardgamematcher.com/game/heat-pedal-to-the-metal';
  await expect(page.locator('#bgm-overlay .bgm-overlay-open-link')).toHaveAttribute(
    'href',
    expected
  );
  await expect(page.locator('#bgm-overlay .bgm-my-star-on')).toHaveCount(4);
  await expect(page.locator('#bgm-overlay [data-type="wishlist"]')).toHaveCount(0);
  await expect(page.locator('#bgm-overlay [data-type="wanttoplay"].bgm-active')).toHaveCount(1);
  const popup = await context.newPage();
  await pinActiveTab(popup, url);
  await popup.addInitScript(() => {
    chrome.tabs.create = (opts) => {
      window.openedGame = opts.url;
    };
    window.close = () => {};
  });
  await popup.goto('chrome-extension://' + extensionId + '/src/popup/popup.html');
  await popup.click('#extract-btn', { timeout: 5000 });
  await expect.poll(() => popup.evaluate(() => window.openedGame)).toContain(expected);
});
