import { readFile } from 'node:fs/promises';
import { test, expect } from './fixtures/extension.js';
import { serveFixture, mockJson, mockResolve, pinActiveTab } from './helpers/routes.js';

test('Philibert product page renders the BGM overlay (BGM-976)', async ({ context }) => {
  await serveFixture(
    context,
    'https://www.philibertnet.com/fr/asmodee/12345-catan.html',
    'shops/philibert-product.html'
  );

  await mockResolve(context, {
    id: 13,
    name: 'Catan',
    slug: 'catan',
    display_rating: 7.2,
    digital_platforms: ['board-game-arena', 'steam'],
  });
  await mockJson(context, 'https://boardgamematcher.com/api/collections/13', {
    collection_types: ['wanttoplay'],
  });

  const page = await context.newPage();
  await page.goto('https://www.philibertnet.com/fr/asmodee/12345-catan.html');

  const overlay = page.locator('#bgm-overlay');
  await expect(overlay).toBeVisible({ timeout: 8000 });
  await expect(overlay.locator('.bgm-strip-card')).toBeVisible();
  await expect(overlay.locator('.bgm-u-cover')).toBeVisible();
  await expect(overlay.locator('.bgm-u-title')).toBeVisible();
  await expect(overlay.locator('.bgm-u-title')).toHaveText('Catan');
  await expect(overlay.locator('.bgm-u-report-hint')).toHaveText(
    /^(?:Auto-detected|Détection auto|Automatisch erkannt|Detección automática|Rilevato automaticamente)$/
  );
  const coverBox = await overlay.locator('.bgm-u-cover').boundingBox();
  expect(Math.round(coverBox?.width || 0)).toBe(34);
  expect(Math.round(coverBox?.height || 0)).toBe(42);
  await expect(overlay.locator('.bgm-strip-comm')).toHaveText('★ 3.6');
  await expect(overlay.locator('.bgm-u-hint--online')).toHaveText(
    /^(?:Playable online|Jouable en ligne|Online spielbar|Jugable en línea|Giocabile online)\s*:\s*BGA, Steam$/
  );
  await expect(overlay.locator('.bgm-strip-pl[data-type="wanttoplay"].bgm-active')).toHaveCount(1);
  await expect(overlay.locator('[data-type="wishlist"]')).toHaveCount(0);
  await expect(overlay.locator('.bgm-overlay-open-link')).toHaveAttribute(
    'href',
    /^https:\/\/boardgamematcher\.com\/game\/catan\?.*utm_content=overlay-cta$/
  );
  await expect(overlay.locator('.bgm-overlay-open-link')).toContainText(/View on the site ↗$/);

  // Prototype B unified mini-header: − (collapse) and × (dismiss)
  const collapseBtn = overlay.locator('.bgm-overlay-collapse');
  const dismissBtn = overlay.locator('.bgm-overlay-header .bgm-overlay-dismiss');
  await expect(collapseBtn).toBeVisible();
  await expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(dismissBtn).toBeVisible();

  // Collapse in place to compact pill (shows 5★ rating + collection status) and persists per domain
  await collapseBtn.click();
  await expect(overlay.locator('.bgm-strip-card')).toBeHidden();
  await expect(overlay.locator('.bgm-floating-pill')).toBeVisible();
  await expect(overlay.locator('.bgm-floating-pill')).toHaveAttribute('aria-expanded', 'false');
  await expect(overlay.locator('.bgm-floating-pill-label')).toHaveText('★ 3.6');
  await expect(overlay.locator('.bgm-pill-collection')).toBeVisible();

  // Reloading Philibert remembers compact mode for philibertnet.com
  await page.reload();
  await expect(overlay).toBeVisible({ timeout: 8000 });
  await expect(overlay.locator('.bgm-strip-card')).toBeHidden();
  await expect(overlay.locator('.bgm-pill-expand')).toBeVisible();

  // Expand back via explicit Expand/Déplier button, then dismiss via ×
  await overlay.locator('.bgm-pill-expand').click();
  await expect(overlay.locator('.bgm-strip-card')).toBeVisible();
  await expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');
  await dismissBtn.click();
  await expect(overlay).toHaveCount(0, { timeout: 2000 });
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
  let markResolved;
  const resolveCalled = new Promise((resolve) => {
    markResolved = resolve;
  });
  await mockResolve(context, (item) => {
    markResolved();
    return item.name === 'Root' ? { id: 1, name: 'Root', slug: 'root' } : null;
  });
  const page = await context.newPage();
  await page.goto(url);
  await resolveCalled;
  await page.waitForTimeout(200);
  await expect(page.locator('#bgm-overlay')).toHaveCount(0);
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
  await mockJson(context, /boardgamematcher\.com\/api\/companion\/profiles\.json/, profiles);
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  await worker.evaluate(() => refreshProfiles());
  await context.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<body id="product"><h1 class="product-title">Heat</h1><span class="product-top-features__item-label">1 à 6 joueurs</span></body>',
    })
  );
  await mockResolve(context, (item) =>
    item.player_range?.min === 1 && item.player_range?.max === 6
      ? {
          id: 2,
          name: 'Heat: Pedal to the Metal',
          slug: 'heat-pedal-to-the-metal',
          min_players: 1,
          max_players: 6,
          digital_platforms: [],
        }
      : null
  );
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
  const expected =
    /^https:\/\/boardgamematcher\.com\/game\/heat-pedal-to-the-metal\?.*utm_content=overlay-cta$/;
  await expect(page.locator('#bgm-overlay .bgm-overlay-open-link')).toHaveAttribute(
    'href',
    expected
  );
  await expect(page.locator('#bgm-overlay .bgm-my-star-on')).toHaveCount(4);
  await expect(page.locator('#bgm-overlay [data-type="wishlist"]')).toHaveCount(0);
  await expect(page.locator('#bgm-overlay [data-type="wanttoplay"].bgm-active')).toHaveCount(1);
  await expect(page.locator('#bgm-overlay .bgm-u-hint--tabletop')).toHaveText(
    /^(?:Tabletop only|Jeu physique uniquement|Nur als Brettspiel|Solo juego físico|Solo gioco fisico)$/
  );
});

test('Philibert /fr/awards/3-as-d-or renders catalog badges without floating overlay (BGM-1874)', async ({
  context,
}) => {
  const url = 'https://www.philibertnet.com/fr/awards/3-as-d-or';
  const profiles = JSON.parse(
    await readFile(new URL('../patterns/built-in.json', import.meta.url), 'utf8')
  );
  await mockJson(context, /boardgamematcher\.com\/api\/companion\/profiles\.json/, profiles);
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  await worker.evaluate(() => refreshProfiles());

  await context.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html lang="fr"><body>
        <div id="center_column">
          <h1>As d'Or</h1>
          <div class="product-card">
            <img class="product-card__thumb" src="https://cdn1.philibertnet.com/1-toy.jpg" width="120" height="120" />
            <a class="product-card__title" href="/fr/repos-production/150101-toy-battle-5425016929018.html">Toy Battle</a>
          </div>
          <div class="product-card">
            <img class="product-card__thumb" src="https://cdn1.philibertnet.com/2-mookies.jpg" width="120" height="120" />
            <a class="product-card__title" href="/fr/scorpion-masque/150102-l-ile-des-mookies-0807658009993.html">L'île des Mookies</a>
          </div>
          <div class="product-card">
            <img class="product-card__thumb" src="https://cdn1.philibertnet.com/3-zenith.jpg" width="120" height="120" />
            <a class="product-card__title" href="/fr/play-punk/150103-zenith-3770016123456.html">Zenith</a>
          </div>
          <div class="product-card">
            <img class="product-card__thumb" src="https://cdn1.philibertnet.com/4-civolution.jpg" width="120" height="120" />
            <a class="product-card__title" href="/fr/super-meeple/150104-civolution-3770023059992.html">Civolution</a>
          </div>
        </div>
      </body></html>`,
    })
  );

  const gamesByName = {
    'Toy Battle': { id: 101, name: 'Toy Battle', slug: 'toy-battle', display_rating: 3.9 },
    "L'île des Mookies": {
      id: 102,
      name: "L'île des Mookies",
      slug: 'l-ile-des-mookies',
      display_rating: 3.8,
    },
    Zenith: { id: 103, name: 'Zenith', slug: 'zenith', display_rating: 4.1 },
    Civolution: { id: 104, name: 'Civolution', slug: 'civolution', display_rating: 4.3 },
  };
  await mockResolve(context, (item) => gamesByName[item.name] || null);
  await mockJson(context, 'https://boardgamematcher.com/api/collections/**', {
    collection_types: [],
  });

  const page = await context.newPage();
  await page.goto(url);
  await expect(page.locator('.bgm-cat-badge')).toHaveCount(4, { timeout: 8000 });
  await expect(page.locator('.bgm-cat-badge').first().locator('.bgm-cat-badge-logo')).toHaveText(
    'BGM'
  );
  await expect(page.locator('.bgm-cat-badge').first().locator('.bgm-cat-badge-score')).toHaveText(
    '★ 3.9'
  );
  await expect(page.locator('#bgm-overlay')).toHaveCount(0);
});
